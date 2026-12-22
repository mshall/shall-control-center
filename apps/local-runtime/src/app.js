// Shall Control Center — local runtime app (Hono).
// Serves the branded shell, brand config, health/readiness, and exposes
// verified platform state (never fabricated) from the canonical store.
import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { openStore, migrate } from '@shall/shall-store';
import { createBackup } from '@shall/shall-backup';
import { IdentityService } from '@shall/shall-identity';
import { PolicyEngine, DEFAULT_EXECUTION_POLICIES, ApprovalService } from '@shall/shall-policy';
import { checkFlow, guardAiRequest, classifyContent, DATA_CLASSES } from '@shall/shall-classification';
import {
  KnowledgeService, CONTEXT_CATEGORIES, getKnowledgeRecord, pinKnowledgeRecord, unpinKnowledgeRecord,
  softDeleteKnowledgeRecord, restoreKnowledgeRecord, editKnowledgeRecord, searchKnowledge,
  listKnowledgeVersions, setKnowledgeRetention, applyRetention, exportKnowledgePackage,
  importKnowledgePackage, KnowledgeConflictError,
} from '@shall/shall-knowledge';
import { WorkflowService, definitionOfDone } from '@shall/shall-flow';
import {
  ExecutionService, DurablePromptScheduler, LocalCodingAgent, ollamaCodingModel,
  createExecutionContext, persistExecutionContext, resolveExecutionDirectory,
  collectGitEvidence, defaultVerificationCommand, ExecutionContextError, buildExecutionEnvironment, ensureExecutionEnvironment,
  listWorktrees, createIsolatedWorktree, releaseWorktree, WorktreeError,
  sampleResources,
  parseToolSelectionInput, readToolSelection, validateToolSelection, toolSelectionsEqual,
  toolPolicyFromMetadata, describeToolPolicy,
} from '@shall/shall-execute';
import { AgentOrg } from '@shall/shall-agents';
import { DeviceService } from '@shall/shall-device';
import { loadBrand, DATA_DIR } from './brand.js';
import { loadBranding } from './branding.js';
import { loadGameReference } from './gameReference.js';
import { createResourceSchedulerProfile } from './resourceSchedulerAdapter.js';
import { createHostResourceFacts } from './hostResourceFacts.js';
import { createV7Runtime, V7RuntimeError } from './v7Runtime.js';
import { createV7ContextBackup } from './v7ContextBackup.js';
import {
  PROMPT_CONTEXT_LOCAL_DESTINATION, buildPromptContext, loadPromptContext,
  promptContextDestination, promptContextScope, promptCurrentRequirements,
} from './contextPrompt.js';
import { createV7Orchestration, v7OrchestrationErrorStatus, V7_NIGHT_SHIFT_STATE_KEY, V7_NIGHT_SHIFT_ACTOR } from './v7Orchestration.js';
import { createV7RemoteRuntime, V7RemoteRuntimeError, v7CommandInboxPromptCommandId } from './v7RemoteRuntime.js';
import { createV7RemoteMobile, RemoteMobileError } from './remoteMobile.js';
import { createV7RoutingTeamRuntime, v7RoutingTeamErrorStatus } from './v7RoutingTeamRuntime.js';
import { createV7LifecycleRuntime, v7LifecycleErrorStatus, V7LifecycleError } from './lifecycleRuntime.js';
import { createModelReleaseAdapter, parseModelReleaseAllowList } from './modelReleaseAdapter.js';
import { createModelMarketplace, ModelMarketplaceError } from './modelMarketplace.js';
import { renderOwnerReportHtml } from './ownerReport.js';
import { renderSpecReportHtml } from './specReport.js';
import { renderShell } from './shell.js';
import { renderV3Shell } from './v3-shell.js';
import QRCode from 'qrcode';
import { IntegrationsService, LLM_PROVIDERS, LoginSessions } from './integrations.js';
import { searchHuggingFace, evaluateEligibility, DiscoveryService } from '@shall/shall-model-discovery';
import { assessHardwareFit, createOllamaRuntimeClient } from '@shall/shall-inference';
import { decompose } from '@shall/shall-backlog';
import { route, latestDecision } from '@shall/shall-router';
import { routeForRole } from '@shall/shall-router/roleRouting';
import { selectRoleForTask } from '@shall/shall-router/roleSelection';
import { WorkforceService } from '@shall/shall-workforce';
import { CollabService } from '@shall/shall-collab';
import { PROVIDER_ADAPTERS, evaluateAdapter } from '@shall/shall-providers';
import {
  KNOWN_AGENT_ADAPTERS, discoverInstalledAgents, mergeSelections, saveAgentSelections,
  listAgentInventory, syncAgentInventory, setAgentEnabled, removeAgentRegistration, HandoffService,
} from '@shall/shall-providers/discovery';
import { loadCustomAdapters, mergeCustomAdapters } from '@shall/shall-providers/custom-adapters';
import { renderMarkdownSafe } from '@shall/shall-render';
import {
  ConversationService, BacklogService, ProgressService, ActionCenterService, PromptRevisionService,
  BriefingService, InboxService, TraceabilityService, ObjectiveService, VerificationService,
  ProactiveService, ProactiveScanScheduler, ProactivePolicyRunner, ProactiveWebhookDeliverer, ProactiveOsNotifier, MissionService, STATUS_CATEGORIES, ownerCategoryFor,
  RealityService,
  AutopilotService, SessionHandoffService, MemoryService, MEMORY_EXPORT_LIMITS, SpecService, ContextGraphService, ChallengerService, TemplateService, ModelEvolutionService, HealthService, VariantService, SyntheticUserService, OutcomeEconomicsService, ProductIntelligenceService, DesignStudioService, PreviewService, ComputeNetworkService, CommercialReadinessService, GameStudioService, PermissionService, GameBuildService, GAME_CREATIVE_CATEGORIES, GAME_COST_CLASSES, GAME_BUILD_TARGETS,
  GoalService, GoalError, criterionHash,
} from '@shall/shall-product';
// V6.6 B1 persistent schedules (migration 0067). Direct source import keeps the
// shared package index additive (same pattern as workspaceLifecycle/auth).
import {
  ScheduleService, ScheduleError,
} from '../../../packages/shall-product/src/schedules.js';
// V7 schedule executor: consumes queued safe schedule_runs into ordinary
// prompt_runs rows for the existing DurablePromptScheduler (opt-in wiring).
import { ScheduleExecutor } from './scheduleExecutor.js';
import { NightShiftExecutor, buildNightShiftPromptText, nightShiftPromptTitle } from './nightShiftExecutor.js';
// V6.2 workspace lifecycle: direct source import (index.js is intentionally
// untouched so this stays an additive wiring of the already-merged service).
import { WorkspaceLifecycleService, WorkspaceLifecycleError } from '../../../packages/shall-product/src/workspaceLifecycle.js';
// V6.4 auth runtime slice: direct source imports of the merged pure identity
// core and the normalized account/session service (index.js stays untouched).
import {
  AuthIdentityError, AUTH_CHANNELS, GOOGLE_OIDC, assertGoogleClientId,
  createAuthAttemptStore, verifyGoogleIdToken,
} from '../../../packages/shall-product/src/authIdentity.js';
import {
  AccountMigrationService, AccountMigrationError, assertNoSelfAssertedIdentityHeaders, hashAccountToken,
} from '../../../packages/shall-product/src/accountMigration.js';
// V6.4 §5 route gate: DB-derived session context + central resource authorization.
// Direct source import keeps packages/shall-product/src/index.js untouched.
import {
  PrincipalAuthorizationService, PrincipalAuthorizationError, roleCan,
} from '../../../packages/shall-product/src/principalAuthorization.js';
// V6.4 §5 explicit per-resource shares (migration 0064). Direct source import;
// the shared package index stays untouched so this stays additive.
import {
  ResourceShareService, ResourceShareError,
} from '../../../packages/shall-product/src/resourceShares.js';
// V6.4 §11 / O04 scoped emergency controls: direct source import of the merged
// pure/DB service (packages/shall-product/src/index.js stays untouched).
import {
  EmergencyControlService, EmergencyControlError, EMERGENCY_CONTROL_SCOPES,
} from '../../../packages/shall-product/src/emergencyControl.js';
// V6.4 O01 offline outbox (wired): durable commandId queue over the canonical
// store. Direct source import keeps packages/shall-product/src/index.js untouched.
import {
  OfflineOutboxService, OutboxError, OUTBOX_STATES, OUTBOX_SCOPE_TYPES,
  OUTBOX_PAUSE_REASONS, OUTBOX_AUTH_PAUSE_REASONS, OUTBOX_RESOLUTION_ACTIONS,
  OUTBOX_MAX_LIST_LIMIT,
} from '../../../packages/shall-product/src/offlineOutbox.js';
// V6.4 O03 safe repair routes: collector + executor over the pure planner.
// Direct source import keeps the planner/executor files additive and merged-safe.
import { createRepairService, REPAIR_API_LIMITS } from './repairExecutor.js';
// V6.4 §9 U04 explicit capture consent: host bridge over the merged pure
// capturePolicy. Direct source import keeps package indexes untouched.
import { createCaptureService } from './captureService.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { PluginService } from '@shall/shall-plugins';
// V6.5 plugin discover/action API: direct source imports of the merged offline
// catalog, adapter set and registry/contract (the package index stays untouched).
import {
  CATALOG_VERSION, CATALOG_AS_OF, CATALOG_ENTRIES, getCatalogEntry,
} from '../../../packages/shall-plugins/src/catalog.js';
import {
  ICON_MANIFEST, ICON_URL_PREFIX, ICON_ASSETS_DIR,
} from '../../../packages/shall-plugins/src/icon-manifest.js';
import { createCatalogAdapters, LOCAL_IDS as PLUGIN_LOCAL_ADAPTER_IDS } from '../../../packages/shall-plugins/src/adapters.js';
import { createAdapterRegistry, pluginServiceGate } from '../../../packages/shall-plugins/src/adapter-contract.js';
// V6.5 §6 credential-gated plugin connection lifecycle + Keychain-backed vault.
// Direct source imports keep packages/shall-plugins/src/index.js untouched.
import {
  createConnectionLifecycle, defineProviderFlow, configureProviderFlow,
  PROVIDER_FLOW_CONFIGS, CONNECTION_STATUS,
} from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  createCredentialVault, createMemoryCredentialStore,
} from '../../../packages/shall-plugins/src/secure-store-contract.js';
import {
  createConnectionMetadataStore, CONNECTION_STORE_FORMAT, CONNECTION_STORE_VERSION,
  CONNECTION_STORE_FILENAME,
} from '../../../packages/shall-plugins/src/connection-store.js';
import { createMacosKeychainVault } from '../../../scripts/macos-keychain-vault.mjs';
// V6.4 safe local update engine (sync, local-filesystem only; no network or auto-install).
import {
  getStatus as getUpdateStatus, checkNow as checkUpdatesNow, previewUpdate as previewUpdates,
  applyUpdate as applyUpdates, rollbackUpdate as rollbackUpdates, setChannel as setUpdateEngineChannel,
  appBundleSafetyForRoot as getUpdateAppBundleSafety,
} from '../../../scripts/shall-updates.mjs';
import { UPDATE_CHANNELS } from '../../../packages/shall-product/src/updatePolicy.js';
import { ArtifactService } from '@shall/shall-artifacts';
import { importRepo, scanRepo } from '@shall/shall-onboard';
import { doraMetrics, outcomesReport, NotificationCenter } from '@shall/shall-outcomes';
import { spawn, execFileSync } from 'node:child_process';
import { totalmem, homedir, tmpdir, cpus as osCpus } from 'node:os';
import { statfsSync } from 'node:fs';
import { mkdirSync, mkdtempSync, existsSync, writeFileSync, readFileSync, rmSync, realpathSync, statSync, accessSync, constants } from 'node:fs';
import { join, resolve, dirname, sep , basename, isAbsolute, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, randomBytes, createHash, timingSafeEqual, createPublicKey, verify as cryptoVerify } from 'node:crypto';
// V6.3 Diagnose Shall — direct source import of the merged pure evaluator.
import {
  evaluateRuntimeDiagnostics, validateRuntimeDiagnosticsReport, serializeRuntimeDiagnostics,
  RUNTIME_DIAGNOSTICS_SCHEMA_VERSION,
} from '../../../packages/shall-product/src/runtimeDiagnostics.js';
// Read-only metadata/path helpers already used by the operations CLI. Importing
// this module has no side effects (the CLI entry point is guarded).
import {
  VERSION as SHALL_RUNTIME_VERSION, resolvePaths as resolveRuntimePaths,
  readPidFile as readRuntimePidFile, isPidAlive as isRuntimePidAlive,
} from '../../../scripts/shall.mjs';
// The UI state derivation is pure data (no DOM/Node imports) and is shared so
// /adapters/status `state` agrees exactly with what the Discover module renders.
import { derivePluginState } from './pluginDiscover.js';

// Ollama resolution: user-space install preferred (same as Makefile), else PATH.
const OLLAMA_DEFAULT = join(homedir(), 'Library/Application Support/shall-control-center/tools/ollama/ollama');
const OLLAMA_BIN = process.env.SHALL_OLLAMA_BIN ?? (existsSync(OLLAMA_DEFAULT) ? OLLAMA_DEFAULT : 'ollama');
const OLLAMA_ENV = {
  ...process.env,
  OLLAMA_HOME: process.env.OLLAMA_HOME ?? join(homedir(), 'Library/Application Support/shall-control-center/tools/ollama-home'),
  OLLAMA_HOST: process.env.OLLAMA_HOST ?? '127.0.0.1:11434',
};
// Ollama's server-wide default context was observed at 262144 tokens on this
// Mac (bigger than qwen2.5:0.5b's training context), which makes a cold load
// start a much larger llama-server than a tiny model needs. The explicit load
// route defaults to a modest context; a caller-supplied body.contextWindow
// (including an intentionally larger one) is still passed through unchanged.
const DEFAULT_OLLAMA_LOAD_CONTEXT_WINDOW = 4096;
const SOURCE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
// V6.4 D06 / V6.5 §6.4 — macOS Keychain items are addressed by (service,
// account). The vault already namespaces the service by user + provider; the
// channel/profile component below is what keeps the Stable and Development app
// bundles (same macOS user, same login keychain search list) from addressing
// each other's credentials.
//
// Resolution precedence:
//   1. createApp({ keychainChannel }) — explicit programmatic override.
//   2. the packaged app's Contents/Info.plist ShallProfileName / ShallChannel —
//      this is the bundle the running JS actually lives in. It deliberately
//      beats ambient env because the native host forwards the launch
//      environment and SHALL_CHANNEL is also an unrelated production signal.
//   3. SHALL_KEYCHAIN_CHANNEL / SHALL_PROFILE_NAME / SHALL_CHANNEL — explicit
//      selection for a source checkout/dev run without a packaged Info.plist.
//   4. a known runtime-profile directory name in SHALL_STATE_DIR /
//      SHALL_DATA_DIR / the app dataDir / default DATA_DIR
//      (`shall-control-center` or `shall-control-center-dev`).
//   5. `shall-control-center` (Stable) for a bare source/test run.
// Values may be a profile id or the existing channel name
// (`stable`/`development`). Dots are escaped later by the vault so a channel
// can never blur into another component of the item service.
export const KEYCHAIN_CHANNEL_PROFILES = Object.freeze({
  stable: 'shall-control-center',
  release: 'shall-control-center',
  development: 'shall-control-center-dev',
  dev: 'shall-control-center-dev',
});
const KEYCHAIN_CHANNEL_PROFILE_IDS = new Set(['shall-control-center', 'shall-control-center-dev']);
const KEYCHAIN_CHANNEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function normaliseKeychainChannel(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (raw.length === 0) return null;
  const key = raw.toLowerCase();
  const candidate = Object.prototype.hasOwnProperty.call(KEYCHAIN_CHANNEL_PROFILES, key)
    ? KEYCHAIN_CHANNEL_PROFILES[key]
    : raw;
  return KEYCHAIN_CHANNEL_PATTERN.test(candidate) ? candidate : null;
}

function readPackagedKeychainChannel(sourceRoot) {
  try {
    // The packaged runtime is Contents/Resources/runtime; only accept the
    // plist at the matching Contents/Info.plist of that bundle. A source
    // checkout (or any unrelated ancestor Info.plist) cannot select a channel.
    if (basename(sourceRoot) !== 'runtime') return null;
    const resourcesDir = dirname(sourceRoot);
    const contentsDir = dirname(resourcesDir);
    if (basename(resourcesDir) !== 'Resources' || basename(contentsDir) !== 'Contents') return null;
    const plistPath = join(contentsDir, 'Info.plist');
    if (!statSync(plistPath).isFile()) return null;
    const text = readFileSync(plistPath, 'utf8');
    const readString = (name) => {
      const match = text.match(new RegExp(`<key>\\s*${name}\\s*</key>\\s*<string>([^<]*)</string>`));
      return match ? match[1].trim() : null;
    };
    return normaliseKeychainChannel(readString('ShallProfileName'))
      ?? normaliseKeychainChannel(readString('ShallChannel'));
  } catch {
    return null;
  }
}

/**
 * Resolve the profile id appended to the macOS Keychain item service. Exported
 * for unit tests and operational diagnostics; createApp uses it directly.
 * Passing `option` validates strictly (a bad explicit option throws); bad
 * ambient env values are ignored rather than breaking startup.
 */
export function resolveKeychainChannel({
  option = null,
  env = process.env,
  dataDir = null,
  sourceRoot = SOURCE_ROOT,
} = {}) {
  if (option !== undefined && option !== null) {
    const explicit = normaliseKeychainChannel(option);
    if (!explicit) {
      throw new TypeError('keychainChannel must be a valid profile id or channel name (1-64 letters, digits, . _ -).');
    }
    return explicit;
  }
  const packaged = readPackagedKeychainChannel(sourceRoot);
  if (packaged) return packaged;
  for (const key of ['SHALL_KEYCHAIN_CHANNEL', 'SHALL_PROFILE_NAME', 'SHALL_CHANNEL']) {
    const value = normaliseKeychainChannel(env?.[key]);
    if (value) return value;
  }
  for (const candidate of [env?.SHALL_STATE_DIR, env?.SHALL_DATA_DIR, dataDir, DATA_DIR]) {
    if (typeof candidate !== 'string' || candidate.length === 0) continue;
    let segments;
    try { segments = resolve(candidate).split(sep); } catch { continue; }
    for (let index = segments.length - 1; index >= 0; index--) {
      if (KEYCHAIN_CHANNEL_PROFILE_IDS.has(segments[index])) return segments[index];
    }
  }
  return KEYCHAIN_CHANNEL_PROFILES.stable;
}
const V3_STYLE = readFileSync(new URL('./v3-style.css', import.meta.url), 'utf8');
const V3_CLIENT = readFileSync(new URL('./v3-client.js', import.meta.url), 'utf8');
const V3_EXPERIENCE_ROUTE = readFileSync(new URL('./experienceRoute.js', import.meta.url), 'utf8');
const V3_SIDEBAR_MODEL = readFileSync(new URL('./sidebarModel.js', import.meta.url), 'utf8');
const V3_SETTINGS_REGISTRY = readFileSync(new URL('./settingsRegistry.js', import.meta.url), 'utf8');
const V3_SHORTCUTS = readFileSync(new URL('./shortcuts.js', import.meta.url), 'utf8');
const V3_PLUGIN_DISCOVER = readFileSync(new URL('./pluginDiscover.js', import.meta.url), 'utf8');
const V3_UPDATE_CENTER = readFileSync(new URL('./updateCenter.js', import.meta.url), 'utf8');
const V3_LOGO_MOTION = readFileSync(new URL('./logoMotion.js', import.meta.url), 'utf8');
// V7 D3 paired-device phone page (new static assets; never served through /v3).
const REMOTE_MOBILE_HTML = readFileSync(new URL('./remote-mobile/index.html', import.meta.url), 'utf8');
const REMOTE_MOBILE_PAGE_JS = readFileSync(new URL('./remote-mobile/app.js', import.meta.url), 'utf8');
const REMOTE_MOBILE_PAGE_CSS = readFileSync(new URL('./remote-mobile/style.css', import.meta.url), 'utf8');
const REMOTE_MOBILE_MANIFEST = readFileSync(new URL('./remote-mobile/manifest.webmanifest', import.meta.url), 'utf8');
const REMOTE_MOBILE_SW = readFileSync(new URL('./remote-mobile/sw.js', import.meta.url), 'utf8');

// V6.5 plugin icons — the generated manifest is the complete allowlist.
// Request input is only ever used as a Map key; it never reaches path.join /
// resolve / readFile. Each manifest file is resolved once under the packaged
// assets directory, and only regular, safe-basename SVG files that still exist
// are served. Any other /plugin-icons/:file value is a 404 (no directory
// listings, no fallback file, no path from the URL).
const PLUGIN_ICON_DIR = resolve(SOURCE_ROOT, ICON_ASSETS_DIR);
const PLUGIN_ICON_FILES = new Map();
const PLUGIN_ICON_PUBLIC_PATHS = new Set();
for (const icon of ICON_MANIFEST) {
  const file = typeof icon?.file === 'string' ? icon.file : '';
  if (!/^[a-z0-9][a-z0-9-]*\.svg$/.test(file) || icon.url !== `${ICON_URL_PREFIX}${file}`) continue;
  const absolute = resolve(PLUGIN_ICON_DIR, file);
  if (dirname(absolute) !== PLUGIN_ICON_DIR) continue;
  try {
    const stat = statSync(absolute);
    if (!stat.isFile()) continue;
    const bytes = readFileSync(absolute);
    PLUGIN_ICON_FILES.set(file, { bytes, sha256: icon.sha256, url: icon.url });
    PLUGIN_ICON_PUBLIC_PATHS.add(icon.url);
  } catch { /* a missing manifest asset is simply not served */ }
}
const PLUGIN_ICON_CSP = "default-src 'none'; sandbox";
const PLUGIN_ICON_CACHE = 'public, max-age=3600';

// ---------------------------------------------------------------------------
// V6.3 Diagnose Shall — read-only runtime snapshot collector helpers.
// The collector only observes: it never creates PID/lock metadata, never
// signals a process, never writes the database and never follows redirects.
// Bundle, startup/login and crash-recovery observations are deliberately not
// fabricated here; the evaluator reports those checks as Untested.
// ---------------------------------------------------------------------------
const RUNTIME_ENTRY_RELATIVE = 'apps/local-runtime/src/server.js';
const DIAGNOSTICS_PROBE_TIMEOUT_MS = 1500;
const APP_PACKAGE_VERSION = (() => {
  try {
    const pkg = JSON.parse(readFileSync(join(SOURCE_ROOT, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch { return null; }
})();

function diagnosticsLoopbackHost(host) {
  const name = String(host ?? '').trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (name === 'localhost' || name === '::1') return true;
  if (!/^127(?:\.\d{1,3}){3}$/.test(name)) return false;
  return name.split('.').every((part) => Number(part) <= 255);
}

function diagnosticsRuntimeHost(raw) {
  const host = String(raw ?? '').trim() || '127.0.0.1';
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

function hostForUrl(host) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

/** Read the operations lock without creating or deleting anything. */
function readRuntimeLockObservation(lockFile) {
  let text;
  try { text = readFileSync(lockFile, 'utf8'); } catch (error) {
    return error && error.code === 'ENOENT' ? { exists: false } : { exists: true };
  }
  let data = null;
  try { data = JSON.parse(text); } catch { data = null; }
  const observation = { exists: true };
  if (data && Number.isInteger(data.pid) && data.pid > 0) {
    observation.ownerPid = data.pid;
    try { observation.ownerAlive = isRuntimePidAlive(data.pid); } catch { /* leave unobserved */ }
  }
  if (data && typeof data.createdAt === 'string' && data.createdAt.length <= 64) observation.createdAt = data.createdAt;
  return observation;
}

/** Parse `lsof -Fpcn` listener output into evaluator listener facts. */
function parsePortListenerOutput(text, port) {
  const listeners = [];
  const seen = new Set();
  let pid = null;
  for (const line of String(text).split('\n')) {
    if (!line) continue;
    if (line[0] === 'p') {
      const parsed = Number(line.slice(1));
      pid = Number.isInteger(parsed) && parsed > 0 ? parsed : null;
      continue;
    }
    if (line[0] !== 'n') continue;
    const name = line.slice(1).trim();
    if (!name || name.includes('->')) continue;
    const colon = name.lastIndexOf(':');
    if (colon <= 0) continue;
    const parsedPort = Number(name.slice(colon + 1));
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) continue;
    let address = name.slice(0, colon);
    if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1);
    const scope = address.indexOf('%');
    if (scope > 0) address = address.slice(0, scope);
    const key = `${pid ?? 'anon'}:${address}:${parsedPort}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (listeners.length < 16) listeners.push({ pid, address, port: parsedPort });
  }
  return listeners;
}

/**
 * Ask the OS which process holds a loopback TCP listening socket. Returns the
 * listeners, [] when lsof ran and found none, or null when inspection is not
 * available (the caller then leaves the port observation out → Untested).
 */
function observePortListeners(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const candidates = ['/usr/sbin/lsof', '/usr/bin/lsof'].filter((candidate) => existsSync(candidate));
  candidates.push('lsof');
  for (const executable of candidates) {
    try {
      const output = execFileSync(executable, ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpcn'], {
        encoding: 'utf8', timeout: DIAGNOSTICS_PROBE_TIMEOUT_MS, maxBuffer: 256 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      });
      return parsePortListenerOutput(output, port);
    } catch (error) {
      if (error && error.code === 'ENOENT') continue;
      const output = error && error.stdout ? String(error.stdout) : '';
      if (error && error.status === 1 && !output.trim()) return [];
      const parsed = output ? parsePortListenerOutput(output, port) : [];
      return parsed.length ? parsed : null;
    }
  }
  return null;
}

/**
 * Loopback self-probe for endpoint identity. No redirects are followed and only
 * the whitelisted health fields are retained (never copy the raw response).
 */
async function probeRuntimeHealth(healthUrl) {
  try {
    const res = await fetch(healthUrl, {
      method: 'GET', redirect: 'manual', headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(DIAGNOSTICS_PROBE_TIMEOUT_MS),
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    let body = null;
    let dataProfile;
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      body = {};
      if (typeof data.status === 'string') body.status = data.status.slice(0, 40);
      if (typeof data.app === 'string') body.app = data.app.slice(0, 120);
      if (typeof data.version === 'string') body.version = data.version.slice(0, 64);
      if (Object.keys(body).length === 0) body = null;
      const profile = data.dataProfile;
      if (profile && typeof profile === 'object' && !Array.isArray(profile)) {
        const safeProfile = {};
        if (typeof profile.id === 'string') safeProfile.id = profile.id.slice(0, 160);
        if (typeof profile.dataDir === 'string') safeProfile.dataDir = profile.dataDir.slice(0, 4096);
        if (Object.keys(safeProfile).length > 0) dataProfile = safeProfile;
      }
    }
    const endpoint = {
      url: healthUrl,
      reachable: true,
      httpStatus: Number.isInteger(res.status) ? res.status : null,
      redirected: res.redirected === true || (res.status >= 300 && res.status < 400),
      body: body ?? null,
    };
    if (dataProfile) endpoint.dataProfile = dataProfile;
    return endpoint;
  } catch {
    return { url: healthUrl, reachable: false };
  }
}

// ---------------------------------------------------------------------------
// V6.4 §4/§5 auth runtime slice — helpers (Google OIDC + first-party session).
// Additive only: legacy bootstrap-owner routes keep their current behavior.
// ---------------------------------------------------------------------------
const AUTH_BINDING_COOKIE = 'shall_auth_binding';
// V6.5 §6: narrow, attempt-bound browser cookie that lets a provider's
// top-level redirect reach the loopback callback when the SameSite=Strict
// session cookie is not sent. Path-scoped so it never reaches other APIs.
const PLUGIN_CONNECTION_BINDING_COOKIE = 'shall_plugin_connection_binding';
const PLUGIN_CONNECTION_BINDING_PATH = '/api/v1/plugins/connections';
const AUTH_SESSION_COOKIE = 'shall_web_session';
const AUTH_RETURN_TARGETS = Object.freeze(['/v3']);
const AUTH_GOOGLE_ISSUERS = Object.freeze(['accounts.google.com', 'https://accounts.google.com']);
// V6.4 session lifecycle (lock / re-auth / session list):
// The account schema has no dedicated lock column and this slice may not add a
// migration, so a server-side lock is recorded durably on the existing session
// row as `revoked_at = now` + `revoked_reason = 'locked'`. A locked token can
// therefore never resolve as signed in; re-auth must pass a fresh Google
// verification before a NEW session is issued. Session ids are random
// `sess_<hex>` values; list endpoints expose only their last 8 characters and
// revoke accepts the full id or that tail, always scoped to the caller's account.
const AUTH_LOCKED_REASON = 'locked';
const AUTH_SESSION_TAIL_LENGTH = 8;
const AUTH_REAUTH_TOKEN_MAX_AGE_MS = 5 * 60 * 1000;
// V6.4 A04 legacy-owner migration: a Google identity that passed the full
// OAuth callback verification can be held as an in-memory, short-lived
// "migration ticket". The ticket is NOT a session credential: it can only be
// used together with a valid single-use local-owner proof token to complete
// the explicit legacy-owner link. Only its opaque id reaches the browser, in
// an HttpOnly SameSite=Strict cookie scoped to /api/v1/auth.
const AUTH_MIGRATION_TICKET_COOKIE = 'shall_migration_ticket';
const AUTH_MIGRATION_TICKET_TTL_MS = 10 * 60 * 1000;
const AUTH_TEST_IDP_ENV = 'SHALL_AUTH_TEST_IDP';
const AUTH_TEST_DATA_ENV = 'SHALL_AUTH_TEST_DATA';
// V6.5 §6 plugin connections — test-only loopback provider gate (same
// multi-signal shape as the auth test IdP: two explicit env flags, a
// non-production runtime, isolated data and an injected loopback-only
// descriptor whose redirect URI is this runtime's own callback route).
const PLUGIN_CONNECTION_TEST_PROVIDER_ENV = 'SHALL_PLUGIN_CONNECTION_TEST_PROVIDER';
const PLUGIN_CONNECTION_TEST_DATA_ENV = 'SHALL_PLUGIN_CONNECTION_TEST_DATA';
const AUTH_CALLBACK_ERROR_STATUS = Object.freeze({
  attempt_expired: 410,
  authorization_denied: 403,
  attempt_cancelled: 409,
  attempt_replayed: 409,
  too_many_pending_attempts: 429,
  signature_verifier_required: 503,
});

function authLoopbackHttpUrl(value) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    return url.protocol === 'http:' && loopback;
  } catch { return false; }
}

function authRedirectUriValid(value) {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && authLoopbackHttpUrl(value);
  } catch { return false; }
}

/** Default authorization-code exchange (PKCE verifier + client secret server-side only). */
async function exchangeGoogleAuthorizationCode({ code, codeVerifier, redirectUri, clientId, clientSecret, tokenEndpoint }) {
  const body = new URLSearchParams({
    code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri,
    grant_type: 'authorization_code', code_verifier: codeVerifier,
  });
  const response = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body, redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('token exchange failed');
  const payload = await response.json();
  if (!payload || typeof payload.id_token !== 'string' || payload.id_token.length === 0) throw new Error('token exchange returned no id_token');
  return { idToken: payload.id_token };
}

/**
 * Default RS256 ID-token signature verifier: fetch the JWKS from the configured
 * URI only, select the key by kid, import it with node:crypto and verify RS256.
 * Keys are cached briefly; an unknown kid forces one refetch.
 */
function createJwksSignatureVerifier({ jwksUri, now = Date.now, fetchImpl = fetch }) {
  let cachedKeys = [];
  let cacheExpiresAt = 0;
  async function loadKeys(force) {
    if (!force && cachedKeys.length > 0 && now() < cacheExpiresAt) return cachedKeys;
    const response = await fetchImpl(jwksUri, {
      headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('jwks fetch failed');
    const data = await response.json();
    const keys = Array.isArray(data?.keys) ? data.keys : [];
    cachedKeys = keys.filter((key) => key && key.kty === 'RSA' && typeof key.kid === 'string'
      && (key.alg === undefined || key.alg === 'RS256') && (key.use === undefined || key.use === 'sig'));
    cacheExpiresAt = now() + 5 * 60 * 1000;
    return cachedKeys;
  }
  return async ({ signingInput, signature, header }) => {
    if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string') return false;
    let key = (await loadKeys(false)).find((candidate) => candidate.kid === header.kid);
    if (!key) key = (await loadKeys(true)).find((candidate) => candidate.kid === header.kid);
    if (!key) return false;
    try {
      const publicKey = createPublicKey({ key, format: 'jwk' });
      return cryptoVerify('sha256', Buffer.from(signingInput, 'utf8'), publicKey, signature) === true;
    } catch { return false; }
  };
}

export function createApp({
  dbPath, integrationsRunner, loginSpawner, dataDir, scheduler: schedulerOptions,
  codingModelCall, codingAgent: codingAgentOverride, executionRunner, buildRunner, autoStartScheduler = true,
  discoveryOptions, openProvider, ollamaRuntime: ollamaRuntimeOverride,
  authNow = null, authExchangeCode = null, authVerifySignature = null, authTestIdp = null,
  // V6.4 A04: server-side seam for the explicit legacy-owner link verifier.
  // Default: accept only a Google identity ticket minted by a fully verified
  // OAuth callback (PKCE/state/nonce/signature/claims) still live in memory.
  // Tests may inject a deterministic verifier here; the runtime never accepts
  // request-body `verified:true` fields or email as identity proof.
  accountMigrationVerifyIdentity = null,
  proactiveScanIntervalMs = Number(process.env.SHALL_PROACTIVE_SCAN_MS ?? 300000),
  allowHealthRepairs = process.env.SHALL_ENABLE_HEALTH_REPAIRS === '1',
  proactiveWebhookAllowlist = process.env.SHALL_PROACTIVE_WEBHOOK_ORIGINS ?? '',
  proactiveWebhookSecret = process.env.SHALL_PROACTIVE_WEBHOOK_SECRET ?? null,
  backupPassphrase = process.env.SHALL_BACKUP_PASSPHRASE ?? null,
  backupDir = process.env.SHALL_BACKUP_DIR ?? null,
  computeWorkerTokenMaxAgeMs = process.env.SHALL_COMPUTE_WORKER_TOKEN_MAX_AGE_MS === undefined ? null : Number(process.env.SHALL_COMPUTE_WORKER_TOKEN_MAX_AGE_MS),
  proactiveOsSender = null,
  // V6.5 inline queue: short Undo window for a tombstoned waiting prompt and
  // the upper bound for waiting on a cooperative cancel acknowledgement.
  queueUndoWindowMs = process.env.SHALL_QUEUE_UNDO_MS === undefined ? 60_000 : Number(process.env.SHALL_QUEUE_UNDO_MS),
  queueCancelAckTimeoutMs = process.env.SHALL_QUEUE_CANCEL_ACK_MS === undefined ? 5_000 : Number(process.env.SHALL_QUEUE_CANCEL_ACK_MS),
  // V6.5 local adapter health/action seam (tests may inject adapters or tune
  // the bounded probe; production uses the real merged local adapters).
  pluginAdapters: pluginAdapterOverride = null,
  pluginHealthTimeoutMs = 2500,
  pluginHealthCacheTtlMs = 30_000,
  // V6.5 §6 plugin connection lifecycle seams. Production defaults are: the
  // 8 public PKCE flow placeholders (+ SHALL_PLUGIN_CONNECTION_FLOWS public
  // clientId/redirectUri overrides), a fail-closed verifier until a provider
  // hook is supplied, and the macOS Keychain vault on darwin (in-memory
  // reference on other platforms). No hook receives a real vendor secret.
  pluginConnectionFlows: pluginConnectionFlowDefinitions = null,
  pluginConnectionVerify = null,
  pluginConnectionRefresh = null,
  pluginConnectionVaultFactory = null,
  // V6.4 D06: explicit channel/profile id for the macOS Keychain item service
  // (default: resolve from the packaged Info.plist, env, or profile dataDir).
  // Does not select or filter connections; it only namespaces their vault.
  keychainChannel = null,
  pluginConnectionNow = null,
  pluginConnectionAttemptTtlMs = null,
  pluginConnectionRefreshSkewMs = null,
  pluginConnectionAuditLimit = null,
  // V6.5 provider persistence: override the safe metadata JSON path (default:
  // <profile data dir>/plugin-connections.json). The `:memory:` DB with no
  // explicit dataDir keeps the old process-memory behaviour (unit tests).
  pluginConnectionMetadataFile = null,
  // Test-only loopback provider descriptor; ignored unless the two env flags
  // + non-production + isolated data + loopback-only descriptor all hold.
  pluginConnectionTestProvider = null,
  // V6.4 O03 safe repair collector/executor seams. Production derives every
  // root from this profile's dataDir, backup dir and CLI paths; tests inject
  // temp roots, a fixed clock, pid liveness and synthetic diagnostics so they
  // never read or write a live owner profile.
  repairRoots = null,
  repairNow = null,
  repairPolicy = null,
  repairDiagnostics = null,
  repairIsPidAlive = null,
  // V6.4 O01 offline outbox test clock (defaults to the real clock).
  outboxNow = null,
  // V6.4 §9 U04 explicit capture seams. Approved roots are never injectable —
  // they always come from server-side project rows. Only the clock, the
  // server/owner origin allowlist and optional host-side screenshot metadata /
  // audit hooks are overridable for tests. Opt-in stays default-off.
  captureNow = null,
  captureAllowedOrigins = null,
  captureInitialOptIn = null,
  capturePreviewTtlMs = null,
  captureScreenshotMeta = null,
  captureAuditSink: captureAuditSinkHook = null,
  // V6.5 Settings → Models: injectable installer spawn + hardware facts seam
  // (tests stub both so no real download / machine probe happens).
  modelInstallerSpawn = null,
  modelMarketplaceHardware = null,
  // V6.6 B1 persistent schedules: deterministic clock + late-grace seams for
  // tests. The background ticker is started only with the runtime scheduler.
  scheduleNow = null,
  scheduleLateGraceMs = 60_000,
  scheduleTickMs = 30_000,
  // V7 schedule executor is OPT-IN and default OFF: explicit createApp option or
  // SHALL_SCHEDULE_EXECUTOR=1. It only runs from the existing schedule tick
  // timer, so autoStartScheduler must also be true (default). Safe by default:
  // existing deployments / tests keep queued schedule_runs unconsumed.
  autoRunSchedules = process.env.SHALL_SCHEDULE_EXECUTOR === '1',
  // V7 C1 Night Shift executor is OPT-IN and default OFF: explicit createApp
  // option or SHALL_NIGHT_SHIFT_EXECUTOR=1. It reuses the existing schedule
  // tick timer and only consumes an explicitly-started persisted session.
  autoRunNightShift = process.env.SHALL_NIGHT_SHIFT_EXECUTOR === '1',
  // V7 runtime wiring seams (C1 budget ledger / B4 watchdog / C2 hardware
  // intelligence). Tests inject a deterministic clock, synthetic host facts and
  // hardware job/model lists; production defaults are the real local probes.
  v7Now = null,
  v7HostResourceFacts = null,
  v7HardwareJobs = null,
  v7HardwareLoadedModels = null,
  v7HardwareProfile = process.env.SHALL_V7_HARDWARE_PROFILE ?? 'balanced',
  v7HardwareThresholds = null,
  v7WatchdogPolicy = null,
  v7WatchdogTickMs = Number(process.env.SHALL_V7_WATCHDOG_TICK_MS ?? 5000),
  v7BudgetTimezone = process.env.SHALL_V7_BUDGET_TIMEZONE ?? 'UTC',
  v7BudgetCurrency = process.env.SHALL_V7_BUDGET_CURRENCY ?? 'USD',
  // V7 claim-time enforcement (C1 budget / C2 hardware / B4 escalation hold).
  // Opt-in, DEFAULT OFF so legacy/default scheduling is unchanged. See
  // docs/implementation/workstreams/v7-runtime-enforcement.md.
  v7HardwareEnforcement = process.env.SHALL_V7_HARDWARE_ENFORCEMENT === '1',
  v7BudgetEnforcement = process.env.SHALL_V7_BUDGET_ENFORCEMENT === '1',
  v7WatchdogAdmissionBlock = process.env.SHALL_V7_WATCHDOG_ADMISSION_BLOCK === '1',
  // V7 C2 hardware idle-model release executor. EXPLICIT opt-in, DEFAULT OFF:
  // only the pure evaluator's releaseIdleModelIds for proven-idle, Shall-owned
  // (allow-list) models are passed to the existing Ollama runtime client's
  // unloadModel(name) (warm eviction only) with a bounded timeout. See
  // docs/implementation/workstreams/v7-hardware-unload.md.
  // V7.1 P0-01 lifecycle coordinator dispatch-lease deadline (max time a
  // persisted task/review attempt may wait for the existing scheduler to claim
  // it before admission fails closed). Default 10 minutes.
  v7LifecycleLeaseMs = Number(process.env.SHALL_V7_LIFECYCLE_LEASE_MS ?? 600000),
  v7HardwareUnload = process.env.SHALL_V7_HARDWARE_UNLOAD === '1',
  v7HardwareUnloadTimeoutMs = Number(process.env.SHALL_V7_HARDWARE_UNLOAD_TIMEOUT_MS ?? 5000),
  v7HardwareUnloadCooldownMs = Number(process.env.SHALL_V7_HARDWARE_UNLOAD_COOLDOWN_MS ?? 30000),
  v7PromptCostEstimator = null,
  v7PromptCostActual = null,
  // V7 C3/C4 seams: server-side passphrase (env fallback), authoritative
  // security metadata (test/runtime injection) and an optional safe JSON
  // snapshot adapter. Restore requests never supply security/account/schema.
  v7BackupPassphrase = process.env.SHALL_V7_BACKUP_PASSPHRASE ?? null,
  v7BackupSecurity = null,
  v7BackupSafeSnapshot = null,
  // V7 D1/C1 wiring seams: optional clock-free host-readiness supplier for a
  // Night Shift preview/start, and the default Mission Control timezone.
  v7NightShiftHostReadiness = null,
  // V7 C1 optional actual-cost seam for Night Shift prompt outcomes; when it
  // is absent (or returns null) the controller records UNKNOWN cost, never 0.
  v7NightShiftActualCost = null,
  v7MissionTimezone = null,
  // V7 D3 owner-managed mobile remote control: config overrides for the pure
  // core, fail-closed verification ports and a safe-snapshot supplier for the
  // Travel Mode readiness report. No network/relay is contacted in this slice.
  v7RemoteConfig = null,
  v7RemoteVerifyIdentity = null,
  v7RemoteVerifyStrongConfirmation = null,
  v7RemoteSafeSnapshot = null,
  v7RemoteDispatchEmergencyStops = true,
} = {}) {
  // Unit tests use an in-memory store; keep their attachment bytes in a
  // throw-away directory instead of writing into the real machine-local data.
  const effectiveDataDir = dataDir ?? (dbPath === ':memory:' ? mkdtempSync(join(tmpdir(), 'shall-app-')) : DATA_DIR);
  mkdirSync(effectiveDataDir, { recursive: true });
  const runtimeDataDir = resolve(effectiveDataDir);
  const databasePath = dbPath ?? join(effectiveDataDir, 'shall-control-center.db');
  const db = openStore(databasePath);
  migrate(db);
  // V6.4 O01 durable offline outbox. Constructing the service ensures its four
  // additive `shall_offline_outbox*` tables on the canonical store (the module
  // owns its schema; no migration file is edited here).
  const offlineOutbox = new OfflineOutboxService(db, typeof outboxNow === 'function' ? { now: outboxNow } : {});
  const readDatabaseReadiness = () => {
    const tables = db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table'").get().c;
    const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(r => r.version);
    return { ready: tables > 0, migrations };
  };
  const identity = new IdentityService(db);
  const policy = new PolicyEngine(db);
  const approvals = new ApprovalService(db);
  const knowledge = new KnowledgeService(db);
  const workflow = new WorkflowService(db);
  // V6.4 A09 env: per-execution HOME/TMPDIR lives under the runtime data dir.
  const executor = new ExecutionService(db, policy, executionRunner, {
    environmentTempRoot: join(runtimeDataDir, 'execution-env'),
  });
  const agentOrg = new AgentOrg(db);
  const devices = new DeviceService(db);
  const integrations = new IntegrationsService(db, integrationsRunner ? { runner: integrationsRunner } : {});
  const workforce = new WorkforceService(db);
  const collab = new CollabService(db);
  const handoffs = new HandoffService(db);
  const conversations = new ConversationService(db);
  const backlogs = new BacklogService(db);
  const progress = new ProgressService(db);
  const actionCenter = new ActionCenterService(db);
  const promptRevisions = new PromptRevisionService(db);
  const plugins = new PluginService(db);
  const artifacts = new ArtifactService(db);
  const briefings = new BriefingService(db, progress);
  const inbox = new InboxService(db, actionCenter);
  const traceability = new TraceabilityService(db);
  const objectives = new ObjectiveService(db);
  const verification = new VerificationService(db);
  const proactive = new ProactiveService(db);
  const proactivePolicyRunner = new ProactivePolicyRunner({ service: proactive, db });
  const proactiveWebhook = new ProactiveWebhookDeliverer({ db, proactive, allowlist: proactiveWebhookAllowlist, secret: proactiveWebhookSecret });
  const proactiveOsNotifier = new ProactiveOsNotifier({ db, proactive, ...(typeof proactiveOsSender === 'function' ? { sender: proactiveOsSender } : {}) });
  const savedProactiveSchedule = db.prepare("SELECT * FROM proactive_scan_settings WHERE id = 'default'").get();
  const effectiveProactiveInterval = savedProactiveSchedule?.interval_ms ?? Number(proactiveScanIntervalMs);
  const proactiveScheduler = Number(effectiveProactiveInterval) > 0 ? new ProactiveScanScheduler({ service: proactive, db, intervalMs: Number(effectiveProactiveInterval) }) : null;
  const proactiveScheduleInitiallyEnabled = savedProactiveSchedule ? Boolean(savedProactiveSchedule.enabled) : Number(effectiveProactiveInterval) > 0;
  const missions = new MissionService(db);
  const reality = new RealityService(db);
  const autopilot = new AutopilotService(db);
  const sessionHandoffs = new SessionHandoffService(db);
  const memory = new MemoryService(db);
  const specs = new SpecService(db);
  const contextGraph = new ContextGraphService(db);
  const gameStudio = new GameStudioService(db, { dataDir: effectiveDataDir });
  const gameBuilds = new GameBuildService(db, { runner: buildRunner || null, godotExport: (gameId) => gameStudio.exportGodotWeb(gameId), godotVerify: (gameId) => { const g = gameStudio.getGame(gameId); if (!g?.engineExportRef) throw new Error('Godot web export ref missing after export'); return `verified Godot web export ${g.engineExportRef}`; } });
  gameBuilds.recoverInterrupted();
  const permissions = new PermissionService(db);
  const activePermissionAborts = new Map();
  function abortPermissionRuns(grantId) { const set = activePermissionAborts.get(grantId); if (!set) return 0; let aborted = 0; for (const controller of [...set]) { try { controller.abort(); aborted++; } catch { /* already aborted */ } } activePermissionAborts.delete(grantId); return aborted; }
  const challenger = new ChallengerService(db);
  const templates = new TemplateService(db);
  const modelEvolution = new ModelEvolutionService(db);
  // A fresh repair backup is only possible through the existing encrypted
  // backup package, an explicit >=12-character passphrase and a real file DB.
  // No passphrase is persisted or returned; in-memory test DBs stay unconfigured.
  const effectiveBackupDir = backupDir ?? join(effectiveDataDir, 'backups');
  const repairBackupRunner = allowHealthRepairs === true && databasePath !== ':memory:'
    && typeof backupPassphrase === 'string' && backupPassphrase.length >= 12
    ? async () => {
      const created = createBackup({ dbPath: databasePath, outDir: effectiveBackupDir, passphrase: backupPassphrase });
      const ts = new Date().toISOString();
      db.prepare('INSERT INTO backups (id,ts,destination,manifest_json,integrity_hash,status) VALUES (?,?,?,?,?,?)')
        .run(created.id, ts, created.path, JSON.stringify({ counts: created.manifestCounts, bytes: created.bytes, files: created.files }), created.dbSha256, 'completed');
      return { id: created.id, path: created.path, bytes: created.bytes, dbSha256: created.dbSha256, manifestCounts: created.manifestCounts };
    }
    : null;
  const health = new HealthService(db, { allowRepairs: allowHealthRepairs === true, backupRunner: repairBackupRunner });
  const variants = new VariantService(db);
  const syntheticUsers = new SyntheticUserService(db);
  const outcomeEconomics = new OutcomeEconomicsService(db);
  const productIntelligence = new ProductIntelligenceService(db);
  const designStudio = new DesignStudioService(db);
  const previews = new PreviewService(db, { dataDir: effectiveDataDir });
  const computeNetwork = new ComputeNetworkService(db, { workerTokenMaxAgeMs: computeWorkerTokenMaxAgeMs });
  const commercial = new CommercialReadinessService(db);
  backlogs.ensureDefault();
  const ollamaRuntime = ollamaRuntimeOverride ?? (() => {
    try { return createOllamaRuntimeClient({ endpoint: process.env.SHALL_OLLAMA_URL ?? 'http://127.0.0.1:11434' }); }
    catch { return null; }
  })();
  const workforceSeed = workforce.seed(); // idempotent default org catalogue (§3)
  const brand = loadBrand(effectiveDataDir);
  const branding = loadBranding();
  const gameReference = loadGameReference();

  // First-run: bootstrap the owner from environment or leave for the setup UI.
  const ownerEmail = process.env.SHALL_OWNER_EMAIL || 'owner@shall.local';
  const ownerName = process.env.SHALL_OWNER_NAME || 'Shall';
  const bootstrap = identity.bootstrapOwner({ email: ownerEmail, displayName: ownerName, orgName: brand.organizationName });

  // V6.2 owner-scoped workspace lifecycle over the existing workspaces table.
  // The owner is always the server-bound bootstrap owner — never a request
  // field. Lifecycle state (per-org default + archive markers) is kept by the
  // service in workforce_settings; no migration/column is added here.
  const workspaceLifecycle = new WorkspaceLifecycleService(db);
  // V6.5 §4 first-class prompt Goals (migration 0063). Actor/owner is always
  // the server-bound bootstrap owner; never a request field. No credential
  // checker is invented here, so goals that declare requiredCredentials stay
  // blocked on activate/resume until a real checker is wired.
  // V6.4 A09: an explicitly shared account (verified w58 share grant, no org
  // membership) is admitted to goal reads/writes for that shared workspace
  // only through the default-off adapter below. Legacy behaviour and normal
  // membership checks are untouched when the adapter is absent/returns null.
  const goals = new GoalService(db, { authorizeSharedActor: (input) => goalSharedActorAccess(input) });
  // V6.6 B1 persistent schedules (migration 0067). Storage + deterministic
  // occurrence arithmetic only: this service never executes a task, calls a
  // provider or performs an external write. Explicit w58 workspace/project
  // shares are admitted through the same default-off adapter as goals.
  const schedules = new ScheduleService(db, {
    clock: typeof scheduleNow === 'function' ? scheduleNow : undefined,
    lateGraceMs: scheduleLateGraceMs,
    authorizeSharedActor: (input) => goalSharedActorAccess(input),
  });
  // Register the fresh bootstrap workspace as its organization's explicit
  // default. `bootstrapOwner()` only returns workspaceId/orgId when it created
  // the row; a reused database returns `created: false`, in which case we never
  // overwrite the operator's chosen default or infer one from row order.
  if (bootstrap.created === true && typeof bootstrap.workspaceId === 'string' && bootstrap.workspaceId) {
    try {
      workspaceLifecycle.setDefault({ ownerId: bootstrap.owner.id, workspaceId: bootstrap.workspaceId });
    } catch (error) {
      // A pre-existing/corrupt lifecycle document must not prevent boot; the
      // workspace routes still fail closed with the service's status/code.
      if (!(error instanceof WorkspaceLifecycleError)) throw error;
    }
  }

  // Ensure every catalogued commercial LLM provider has a store row (§163:
  // status always derives from rows + live checks, never from UI assumptions).
  for (const def of LLM_PROVIDERS) {
    db.prepare(`INSERT INTO providers (id, user_id, kind, display_name, auth_status, eligibility_json)
      VALUES (?, ?, ?, ?, 'not_authenticated', '{}')
      ON CONFLICT (id) DO NOTHING`).run(`prv_${def.kind.replace(/-/g, '_')}`, bootstrap.owner.id, def.kind, def.name);
  }

  const app = new Hono();
  // V7 runtime wiring holder. It is assigned after the durable scheduler
  // exists; the pushStep and prompt-worker hooks below consult it at call time
  // (the scheduler only starts after createApp has finished wiring).
  let v7Runtime = null;
  let v7WatchdogTimer = null;

  // --- V6.4 auth runtime configuration (additive; no legacy route is re-gated) ---
  // Google env placeholders (v64-auth-core handoff):
  //   SHALL_GOOGLE_CLIENT_ID / SHALL_GOOGLE_CLIENT_SECRET / SHALL_GOOGLE_REDIRECT_URI
  // SHALL_AUTH_COOKIE_SECURE=1 forces Secure cookies (an https redirect URI also does).
  // The loopback test IdP is honoured ONLY with SHALL_AUTH_TEST_IDP=1 AND
  // SHALL_AUTH_TEST_DATA=1 AND no production signal AND isolated/test data AND an
  // injected loopback test IdP whose clientId/redirectUri match the configured
  // placeholders. A release environment can never enable it through one env flag.
  const authClientId = String(process.env.SHALL_GOOGLE_CLIENT_ID ?? '').trim();
  const authClientSecret = String(process.env.SHALL_GOOGLE_CLIENT_SECRET ?? '').trim();
  const authRedirectUri = String(process.env.SHALL_GOOGLE_REDIRECT_URI ?? '').trim();
  const authNowMs = () => {
    const value = typeof authNow === 'function' ? authNow() : Date.now();
    const ms = value instanceof Date ? value.getTime() : Number(value);
    if (!Number.isFinite(ms)) throw new Error('auth clock must return a finite epoch time');
    return ms;
  };
  const authNonProduction = process.env.NODE_ENV !== 'production'
    && process.env.SHALL_RELEASE !== '1'
    && !['stable', 'release'].includes(String(process.env.SHALL_CHANNEL ?? '').toLowerCase());
  const authIsolatedData = databasePath === ':memory:'
    || (typeof dataDir === 'string' && dataDir.length > 0 && resolve(dataDir) !== resolve(DATA_DIR));
  const authTestMode = Boolean(
    process.env[AUTH_TEST_IDP_ENV] === '1'
    && process.env[AUTH_TEST_DATA_ENV] === '1'
    && authNonProduction && authIsolatedData
    && authTestIdp
    && authLoopbackHttpUrl(authTestIdp.authorizationEndpoint)
    && authLoopbackHttpUrl(authTestIdp.tokenEndpoint)
    && authLoopbackHttpUrl(authTestIdp.jwksUri)
    && authTestIdp.clientId === authClientId
    && authTestIdp.redirectUri === authRedirectUri,
  );
  let authClientIdValid = false;
  try { assertGoogleClientId(authClientId); authClientIdValid = true; } catch { /* not configured */ }
  const authConfigured = Boolean(authClientIdValid && authClientSecret && authRedirectUriValid(authRedirectUri));
  const authCookieSecure = process.env.SHALL_AUTH_COOKIE_SECURE === '1'
    || (() => { try { return new URL(authRedirectUri).protocol === 'https:'; } catch { return false; } })();
  const authEndpoints = authTestMode
    ? { authorizationEndpoint: authTestIdp.authorizationEndpoint, tokenEndpoint: authTestIdp.tokenEndpoint, jwksUri: authTestIdp.jwksUri }
    : { authorizationEndpoint: GOOGLE_OIDC.authorizationEndpoint, tokenEndpoint: GOOGLE_OIDC.tokenEndpoint, jwksUri: GOOGLE_OIDC.jwksUri };
  const authAttempts = createAuthAttemptStore({ now: authNowMs, allowedReturnTargets: AUTH_RETURN_TARGETS });
  // V6.4 A04: verified-Google-identity tickets + pending owner-link contexts.
  // Both live only in this process (non-persistent, bounded TTL) and are never
  // logged, serialized to the DB, or usable as a session.
  const authMigrationTickets = new Map();
  const authMigrationContexts = new Map();
  const authMigrationPrune = (nowMs) => {
    for (const [id, ticket] of authMigrationTickets) {
      if (!ticket || ticket.expiresAt <= nowMs) authMigrationTickets.delete(id);
    }
    for (const [state, context] of authMigrationContexts) {
      if (!context || context.expiresAt <= nowMs) authMigrationContexts.delete(state);
    }
  };
  // Default identity verifier for AccountMigrationService.completeLink: accepts
  // ONLY a ticket that the OAuth callback created after verifyGoogleIdToken
  // returned claims, that is still unexpired, and whose exact issuer/subject
  // matches the claim being completed. Missing/expired/mismatched -> 422 from
  // the service (fail closed). No email, no body-supplied claims.
  const authMigrationDefaultVerifyIdentity = async (confirmation, claim) => {
    const ticketId = confirmation && typeof confirmation.ticketId === 'string' ? confirmation.ticketId : '';
    const ticket = ticketId ? authMigrationTickets.get(ticketId) : null;
    if (!ticket || ticket.expiresAt <= authNowMs()) {
      throw new Error('verified Google identity ticket is missing or expired');
    }
    if (ticket.issuer !== claim.issuer || ticket.subject !== claim.subject) {
      throw new Error('verified Google identity does not match the migration claim');
    }
    return {
      verified: true, issuer: ticket.issuer, subject: ticket.subject,
      verifiedAt: ticket.verifiedAt, method: 'google-id-token',
    };
  };
  const accountMigration = new AccountMigrationService(db, {
    now: () => new Date(authNowMs()),
    verifyIdentity: typeof accountMigrationVerifyIdentity === 'function'
      ? accountMigrationVerifyIdentity
      : authMigrationDefaultVerifyIdentity,
  });
  // V6.4 §5: DB-backed explicit per-resource shares (migration 0064). The bound
  // shareProvider is passed to the authorization core below so a shared account
  // receives only the listed actions on the named resource (and, per w58, its
  // authorized descendants). Grants are re-read on every authorization call:
  // revoking or expiring a share takes effect on the very next request.
  const resourceShareService = new ResourceShareService(db, { now: () => new Date(authNowMs()) });
  // V6.4 §5: shared authorization core bound to the same DB/clock/account service
  // and the DB-backed share provider. Used only to authorize request-scoped
  // session contexts (never for legacy bootstrap contexts); legacy runs without
  // configured auth keep their routes.
  const principalAuthz = new PrincipalAuthorizationService(db, {
    accountMigration,
    now: () => new Date(authNowMs()),
    shareProvider: resourceShareService.shareProvider,
  });
  // ---------------------------------------------------------------------------
  // V6.4 A09 — per-principal execution isolation helpers.
  // A shared account is never turned into an organization member. Instead the
  // same DB-backed explicit share provider that authorized the request is
  // re-read at every execution boundary, scoped to the initiating user and the
  // concrete project/workspace. Anything missing, expired, revoked or of the
  // wrong action fails closed (safe blocked state — never a fallback to owner).
  // ---------------------------------------------------------------------------
  function shareGrantsForUser(userId) {
    try {
      if (typeof userId !== 'string' || !userId) return null;
      const account = db.prepare('SELECT id, status FROM shall_accounts WHERE user_id = ?').get(userId);
      if (!account || account.status !== 'active') return null;
      const grants = resourceShareService.shareProvider({
        accountId: account.id, userId, now: new Date(authNowMs()),
      });
      return { accountId: account.id, grants: Array.isArray(grants) ? grants : [] };
    } catch {
      return null;
    }
  }
  function grantCoversProjectWorkspace(grant, project) {
    if (!grant || typeof grant !== 'object' || !Array.isArray(grant.actions)) return false;
    if (grant.resourceType === 'workspace') return grant.resourceId === project.workspace_id;
    if (grant.resourceType === 'project') return grant.resourceId === project.id;
    return false;
  }
  function goalSharedActorAccess(input) {
    try {
      const userId = input?.userId;
      const workspaceId = input?.workspaceId;
      const requestedProjectId = typeof input?.projectId === 'string' && input.projectId ? input.projectId : null;
      if (typeof userId !== 'string' || !userId || typeof workspaceId !== 'string' || !workspaceId) return null;
      const workspace = db.prepare(`SELECT w.id, w.org_id, o.tenant_id FROM workspaces w
        JOIN organizations o ON o.id = w.org_id WHERE w.id = ?`).get(workspaceId);
      if (!workspace) return null;
      const user = db.prepare('SELECT id, tenant_id, status FROM users WHERE id = ?').get(userId);
      if (!user || user.status !== 'active' || user.tenant_id !== workspace.tenant_id) return null;
      const shared = shareGrantsForUser(userId);
      if (!shared) return null;
      const projectIds = new Set(db.prepare('SELECT id FROM projects WHERE workspace_id = ?')
        .all(workspaceId).map((row) => row.id));
      let canRead = false;
      let canWrite = false;
      for (const grant of shared.grants) {
        const applies = (grant.resourceType === 'workspace' && grant.resourceId === workspaceId)
          || (grant.resourceType === 'project' && requestedProjectId !== null
            && grant.resourceId === requestedProjectId && projectIds.has(grant.resourceId));
        if (!applies) continue;
        if (grant.actions.includes('read')) canRead = true;
        if (grant.actions.some((action) => ['write', 'delete', 'manage', 'approve'].includes(action))) canWrite = true;
      }
      if (!canRead && !canWrite) return null;
      // `admin` mirrors the write capability the HTTP gate already required for
      // goal mutations; reads stay possible with a read-only share.
      return { roles: canWrite ? ['engineer'] : ['observer'], admin: canWrite };
    } catch {
      return null;
    }
  }
  function membershipRolesForOrg(userId, orgId) {
    const account = db.prepare('SELECT id, status FROM shall_accounts WHERE user_id = ?').get(userId);
    if (account) {
      if (account.status !== 'active') return null;
      const membership = db.prepare('SELECT id, status FROM shall_account_memberships WHERE account_id = ? AND organization_id = ?')
        .get(account.id, orgId);
      if (!membership || membership.status !== 'active') return [];
      return db.prepare('SELECT role FROM shall_account_membership_roles WHERE membership_id = ?')
        .all(membership.id).map((row) => row.role);
    }
    const legacy = db.prepare('SELECT org_role FROM org_members WHERE org_id = ? AND user_id = ?').get(orgId, userId);
    return legacy?.org_role ? [legacy.org_role] : [];
  }
  // Is this initiating user still allowed to run a prompt / dispatch in the
  // project's own hierarchy? `mode` selects the minimum action: execute for
  // execute/autonomous runs, read otherwise. Re-read from DB every call.
  function principalExecutionBasis(userId, projectId, mode = 'execute') {
    const project = db.prepare(`SELECT p.id, p.workspace_id, w.org_id, o.tenant_id
      FROM projects p JOIN workspaces w ON w.id = p.workspace_id
      JOIN organizations o ON o.id = w.org_id WHERE p.id = ?`).get(projectId);
    if (!project) return { allowed: false, code: 'authz/not-found' };
    const user = db.prepare('SELECT id, tenant_id, status FROM users WHERE id = ?').get(userId);
    if (!user || user.status !== 'active' || user.tenant_id !== project.tenant_id) {
      return { allowed: false, code: 'execution/initiator-invalid' };
    }
    const executeMode = ['execute', 'autonomous'].includes(mode);
    const roles = membershipRolesForOrg(userId, project.org_id);
    if (roles === null) return { allowed: false, code: 'execution/initiator-invalid' };
    if (roles.some((role) => roleCan(role, executeMode ? 'execute' : 'read'))) {
      return { allowed: true, basis: 'membership', project };
    }
    const shared = shareGrantsForUser(userId);
    if (!shared) return { allowed: false, code: executeMode ? 'authz/execute-share-required' : 'authz/not-found' };
    const grants = shared.grants.filter((grant) => grantCoversProjectWorkspace(grant, project));
    if (executeMode) {
      if (grants.some((grant) => grant.actions.includes('execute'))) return { allowed: true, basis: 'share', project };
    } else if (grants.some((grant) => grant.actions.some((action) => ['read', 'write', 'execute'].includes(action)))) {
      return { allowed: true, basis: 'share', project };
    }
    return { allowed: false, code: executeMode ? 'authz/execute-share-required' : 'authz/not-found' };
  }
  // V6.4 §11 / O04 scoped emergency controls (w63 service, additive wiring).
  // Constructing the service runs ensureEmergencySchema(db) once at boot: the
  // additive emergency_* tables plus the DB dispatch-gate triggers exist before
  // any scheduler is created or started. The existing DurablePromptScheduler
  // (#claimNext), goal claim path and lease inserts already respect the
  // triggers, so no scheduler edit and no new scheduler are needed.
  const emergencyControl = new EmergencyControlService(db, {
    authz: principalAuthz,
    now: () => new Date(authNowMs()),
  });
  const authVerifyResolved = typeof authVerifySignature === 'function'
    ? authVerifySignature
    : createJwksSignatureVerifier({ jwksUri: authEndpoints.jwksUri, now: authNowMs });
  const authExchangeResolved = typeof authExchangeCode === 'function' ? authExchangeCode : exchangeGoogleAuthorizationCode;
  const authNoStore = (c) => { c.header('cache-control', 'no-store'); };
  const clearAuthCookie = (c, name, path, sameSite) => setCookie(c, name, '', {
    path, httpOnly: true, sameSite, secure: authCookieSecure, maxAge: 0,
  });
  // --- V6.4 session lifecycle helpers ---------------------------------------
  const authSessionTail = (id) => (typeof id === 'string' && id.length > AUTH_SESSION_TAIL_LENGTH ? id.slice(-AUTH_SESSION_TAIL_LENGTH) : id);
  // Look up a session row by opaque cookie token (hash only). Never exposes the
  // token or its hash; used to recognise a server-side lock marker.
  const authSessionRowByToken = (token) => {
    if (typeof token !== 'string' || token.length === 0) return null;
    try { return db.prepare('SELECT * FROM shall_account_sessions WHERE token_hash = ?').get(hashAccountToken(token)) ?? null; }
    catch { return null; }
  };
  const authIsLockedSessionRow = (row) => Boolean(
    row && row.revoked_at && typeof row.revoked_reason === 'string'
    && (row.revoked_reason === AUTH_LOCKED_REASON || row.revoked_reason.startsWith(`${AUTH_LOCKED_REASON}:`)),
  );
  // Single shape for "this session is locked; re-authenticate with Google".
  // HTTP 401 (not 423) because the w47 account UI treats 401/403 as
  // unauthenticated; the explicit `locked` / `reauthRequired` flags and the
  // stable `session/locked` code distinguish it from an ordinary sign-out.
  const authLockedSessionBody = (row) => ({
    error: 'session is locked; re-authenticate with Google',
    code: 'session/locked',
    locked: true,
    reauthRequired: true,
    session: { idTail: authSessionTail(row.id) },
    reauth: { start: '/api/v1/auth/google/start', intent: 'reauth' },
  });
  // Redacted session view: id tail + times + current only. Never the full id,
  // the account id, the token hash or any token.
  const authSessionView = (row, currentId) => ({
    id: authSessionTail(row.id),
    idTail: authSessionTail(row.id),
    current: row.id === currentId,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    idleExpiresAt: row.idle_expires_at,
    absoluteExpiresAt: row.absolute_expires_at,
    expiresAt: row.absolute_expires_at,
  });
  // Server-side re-auth context for an OAuth attempt, keyed by its state. The
  // attempt store itself is unmodified; this sibling map remembers that the
  // attempt was started with intent:'reauth' and which account/session it must
  // bind to. Entries live only for the attempt TTL (10 min) and are deleted as
  // soon as the callback consumes the attempt.
  const authReauthContexts = new Map();
  const pruneAuthReauthContexts = (nowMs) => {
    for (const [state, context] of authReauthContexts) {
      if (!context || context.expiresAt <= nowMs) authReauthContexts.delete(state);
    }
  };
  // Parse an optional JSON object body for auth lifecycle routes.
  const readAuthJsonObject = async (c) => {
    const raw = await c.req.text();
    if (!raw.trim()) return { ok: true, body: {} };
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return { ok: false }; }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
    return { ok: true, body: parsed };
  };

  // --- V6.4 §5 protected data-route gate --------------------------------------
  // Active only when real Google auth is configured OR the multi-signal loopback
  // test mode is active. With auth unconfigured the legacy bootstrap-owner local
  // behaviour is preserved unchanged (all pre-V6.4 tests rely on this).
  const authRouteGateEnabled = authConfigured || authTestMode;
  const authPublicApiPaths = new Set([
    '/api/v1/health', '/api/v1/readiness', '/api/v1/brand',
    '/api/v1/classification/classes', '/api/v1/classification/check-flow', '/api/v1/classification/guard',
  ]);
  const authPublicPaths = new Set([
    '/', '/classic', '/v3', '/app', '/game', '/manifest.webmanifest', '/sw.js',
    '/v3/style.css', '/v3/client.js', '/v3/experienceRoute.js', '/v3/sidebarModel.js', '/v3/settingsRegistry.js',
    '/v3/shortcuts.js', '/v3/pluginDiscover.js', '/v3/updateCenter.js', '/v3/logoMotion.js',
    '/game/icon.svg', '/game/icon-192.png', '/game/icon-512.png',
    ...branding.assets.keys(), ...gameReference.files.keys(),
  ]);
  // The DB account of the legacy bootstrap owner is the instance owner account.
  // Never derived from a request field; the auth callback only links identities
  // to an existing account through the explicit owner-proof flow.
  // Resolved lazily: bootstrapOwner() runs after migrate(), so its account row
  // (created by the explicit owner-proof link flow) may not exist at boot.
  const authInstanceOwnerAccountId = () => db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(bootstrap.owner.id)?.id ?? null;
  const authIsInstanceOwner = (ctx) => Boolean(ctx && ctx.principal?.accountId === authInstanceOwnerAccountId());
  // Request principal's legacy user id for routes still bound to the legacy
  // owner-scoped services; equals bootstrap.owner.id when auth is unconfigured.
  const ownerIdForRequest = (c) => c.get('authContext')?.principal?.userId ?? bootstrap.owner.id;
  const authGateDeny = (c, status, code, message, extra = {}) => {
    c.header('cache-control', 'no-store');
    return c.json({ error: message ?? code, code, ...extra }, status);
  };
  const authzErrorResponse = (c, error) => {
    if (error instanceof PrincipalAuthorizationError) {
      return authGateDeny(c, error.status ?? 403, error.code ?? 'authz/forbidden', error.message,
        error.details && Object.keys(error.details).length ? { details: error.details } : {});
    }
    throw error;
  };
  const authzRequire = (c, ctx, request) => {
    try { principalAuthz.authorize(ctx, request); return null; }
    catch (error) { return authzErrorResponse(c, error); }
  };
  const authzAccessibleIds = (ctx, type, action = 'read') => principalAuthz.accessibleIds(ctx, { type, action });
  const authzOrganizationIds = (ctx) => principalAuthz.searchScope(ctx).organizationIds;

  // ---------------------------------------------------------------------------
  // V6.4 A05: w58 parent mapping for the remaining families that have no
  // first-class authz type (backlog scope columns, attachment project_id,
  // handoff/spec/design rows). Each helper maps the row's *own* scope column
  // onto a parent the core already authorizes and never grants more than that
  // parent action. A session-free (legacy) request never reaches these.
  // ---------------------------------------------------------------------------
  const AUTHZ_APPROVAL_SCOPE_TYPES = Object.freeze({
    project: 'project', workspace: 'workspace', conversation: 'conversation',
    prompt: 'prompt', prompt_run: 'prompt', queue: 'prompt', game: 'game',
    artifact: 'artifact', device: 'device', memory: 'memory',
    task: 'work_item', work_item: 'work_item', goal: 'goal',
    organization: 'organization', org: 'organization', tenant: 'tenant',
    // V7 C1 follow-up: a `step`/`criterion` approval names a criterion in a
    // goal's CURRENT revision. It resolves to that exact goal below; an
    // unknown or ambiguous criterion id is refused (never widened).
    step: 'goal', criterion: 'goal',
  });
  const AUTHZ_APPROVAL_STEP_SCOPES = new Set(['step', 'criterion']);
  // Resolve a criterion id to the single goal whose current revision defines
  // it. Ambiguous ids (the same criterion id in two goals) fail closed 409.
  const resolveApprovalCriterionTarget = (scopeId) => {
    const id = typeof scopeId === 'string' ? scopeId.trim() : '';
    if (!id) return { ok: false, status: 400, code: 'approval/invalid-request', message: 'scopeId is required for a criterion approval' };
    const rows = db.prepare(`SELECT g.id AS goal_id, g.current_revision, g.title AS goal_title, g.state,
        g.archived_at, g.deleted_at, r.content_json
      FROM goals g JOIN goal_revisions r ON r.goal_id = g.id AND r.version = g.current_revision`).all();
    const matches = [];
    for (const row of rows) {
      let content = null;
      try { content = JSON.parse(row.content_json); } catch { continue; }
      const criteria = Array.isArray(content?.acceptanceCriteria) ? content.acceptanceCriteria : [];
      const criterion = criteria.find((entry) => entry && typeof entry === 'object' && entry.id === id);
      if (!criterion) continue;
      let hash = null;
      try { hash = criterionHash(criterion); } catch { hash = null; }
      matches.push({
        goalId: row.goal_id, goalTitle: row.goal_title, revision: row.current_revision,
        state: row.state, archived: Boolean(row.archived_at || row.deleted_at),
        criterion, criterionHash: hash,
      });
    }
    if (matches.length === 0) return { ok: false, status: 404, code: 'authz/not-found', message: 'criterion not found for this principal' };
    if (matches.length > 1) {
      return { ok: false, status: 409, code: 'authz/ambiguous-target', message: 'criterion id is defined by more than one goal; refusing an inexact approval target' };
    }
    return { ok: true, ...matches[0] };
  };
  // POST /approvals names its target in the body rather than by an existing
  // approval id, so authorize the target resource the same way w58 resolves an
  // approval row's scope/scope_id (including organization / tenant scopes).
  const authzApprovalTargetRequire = (c, ctx, scope, scopeId, action = 'write') => {
    const scopeName = typeof scope === 'string' ? scope.trim().toLowerCase() : '';
    const id = typeof scopeId === 'string' ? scopeId.trim() : '';
    if (!scopeName || !id) return authGateDeny(c, 400, 'authz/invalid-request', 'scope and scopeId are required for an approval');
    const type = AUTHZ_APPROVAL_SCOPE_TYPES[scopeName];
    if (!type) return authGateDeny(c, 404, 'authz/not-found', 'approval target is not supported for this principal');
    if (AUTHZ_APPROVAL_STEP_SCOPES.has(scopeName)) {
      const target = resolveApprovalCriterionTarget(id);
      if (!target.ok) return authGateDeny(c, target.status, target.code, target.message);
      return authzRequire(c, ctx, { type: 'goal', id: target.goalId, action });
    }
    if (type === 'organization') {
      if (!authzOrganizationIds(ctx).includes(id)) return authGateDeny(c, 404, 'authz/not-found', 'organization not found for this principal');
      return null;
    }
    if (type === 'tenant') {
      if (id !== ctx.principal?.tenantId) return authGateDeny(c, 404, 'authz/not-found', 'tenant not found for this principal');
      if (!authzOrganizationIds(ctx).length) return authGateDeny(c, 403, 'authz/forbidden', 'an active organization membership is required');
      return null;
    }
    return authzRequire(c, ctx, { type, id, action });
  };

  // ---- V7 C1 approval context + exact step/revision binding -----------------
  // ApprovalService persists only the payload sha256 (contract: no schema
  // change here). The operator-facing operation/impact/cost/alternatives and
  // the exact goal-revision binding for `step`/`criterion` approvals are kept
  // as additive audit_events rows (action 'approval.context'). The decision is
  // always re-derived from the CURRENT approvals row + CURRENT goal revision,
  // never trusted from these display fields.
  const APPROVAL_CONTEXT_ACTION = 'approval.context';
  const APPROVAL_DECISION_ALIASES = Object.freeze({
    approved: 'approved', approve: 'approved',
    rejected: 'rejected', reject: 'rejected', deny: 'rejected', denied: 'rejected',
    request_changes: 'request_changes', 'request-changes': 'request_changes', changes_requested: 'request_changes',
  });
  const APPROVAL_HIGH_IMPACT_KIND = /(publish|deploy|delete|destroy|drop|purchase|payment|billing|transfer|credential|permission|role|production|release|send|message|export|merge|reset)/i;
  const approvalAudit = (action, payload) => {
    try {
      db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)')
        .run(`ae_${randomUUID().slice(0, 16)}`, action, JSON.stringify(payload));
    } catch { /* an audit write never rewrites the decision outcome */ }
  };
  const approvalText = (value, max = 2000) => {
    if (value === undefined || value === null) return null;
    let text;
    if (typeof value === 'string') text = value.trim();
    else if (typeof value === 'number' || typeof value === 'boolean') text = String(value);
    else { try { text = JSON.stringify(value); } catch { return null; } }
    if (!text) return null;
    return text.length > max ? `${text.slice(0, max)}…` : text;
  };
  const approvalCostText = (value) => {
    if (value === undefined || value === null) return null;
    if (typeof value === 'number' && Number.isFinite(value)) return `${value} minor units`;
    if (typeof value === 'string') return approvalText(value);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const currency = typeof value.currency === 'string' ? value.currency.toUpperCase() : null;
      const amount = [value.estimatedMinor, value.estimatedMaxMinor, value.amountMinor, value.maxMinor, value.limitMinor]
        .find((entry) => typeof entry === 'number' && Number.isFinite(entry));
      if (typeof amount === 'number') {
        const basis = value.estimatedMinor !== undefined || value.estimatedMaxMinor !== undefined ? 'estimated' : 'recorded';
        return `${currency ? `${currency} ` : ''}${amount} minor units (${basis})`;
      }
    }
    return approvalText(value);
  };
  const approvalRequestContext = (body) => {
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const payload = input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload) ? input.payload : {};
    const pick = (...keys) => {
      for (const key of keys) {
        if (input[key] !== undefined && input[key] !== null) return input[key];
        if (payload[key] !== undefined && payload[key] !== null) return payload[key];
      }
      return undefined;
    };
    const rawAlternatives = pick('alternatives', 'alternative');
    const alternatives = Array.isArray(rawAlternatives)
      ? rawAlternatives.map((entry) => approvalText(entry, 500)).filter(Boolean).join(' • ')
      : approvalText(rawAlternatives, 2000);
    return {
      impact: approvalText(pick('impact', 'impactDetail', 'impact_detail')),
      cost: approvalCostText(pick('cost', 'estimatedCost', 'estimated_cost')),
      alternatives: alternatives || null,
      rollback: approvalText(pick('rollback', 'rollbackPlan')),
      environment: approvalText(pick('environment'), 300),
      workspaceId: approvalText(pick('workspaceId'), 200),
      operationDetail: approvalText(pick('operationDetail', 'description', 'summary'), 1000),
    };
  };
  const approvalHighImpact = (kind, request) => {
    if (APPROVAL_HIGH_IMPACT_KIND.test(String(kind ?? ''))) return true;
    if (typeof request?.impact === 'string' && /\b(high|critical|production|irreversible)\b/i.test(request.impact)) return true;
    if (typeof request?.cost === 'string') {
      const amount = Number((request.cost.match(/(\d+)\s+minor units/) ?? [])[1]);
      if (Number.isFinite(amount) && amount > 0) return true;
    }
    return false;
  };
  const recordApprovalContext = (approval, body, binding) => {
    const request = approvalRequestContext(body);
    const context = {
      v: 1, approvalId: approval.id, kind: approval.kind, scope: approval.scope,
      scopeId: approval.scopeId, digest: approval.payloadHash,
      binding: binding && typeof binding === 'object' ? binding : null,
      request, highImpact: approvalHighImpact(approval.kind, request),
    };
    approvalAudit(APPROVAL_CONTEXT_ACTION, context);
    return context;
  };
  const approvalContextMap = () => {
    const map = new Map();
    const rows = db.prepare("SELECT payload_json FROM audit_events WHERE action = 'approval.context' ORDER BY rowid ASC").all();
    for (const row of rows) {
      try {
        const context = JSON.parse(row.payload_json);
        if (context && typeof context.approvalId === 'string') map.set(context.approvalId, context);
      } catch { /* corrupt display context fails closed below */ }
    }
    return map;
  };
  const approvalBindingFor = (scopeName, scopeId) => {
    if (!AUTHZ_APPROVAL_STEP_SCOPES.has(scopeName)) return null;
    const target = resolveApprovalCriterionTarget(scopeId);
    if (!target.ok) return null;
    // No goal title/criterion text is copied into the inbox/audit context:
    // v223 redacts goal titles, so the binding carries ids, revision and hashes only.
    return {
      goalId: target.goalId, revision: target.revision,
      criterionId: scopeId, criterionHash: target.criterionHash,
      criterionWeight: target.criterion.weight ?? null,
    };
  };
  // Null when the exact binding still matches; otherwise the reason the
  // approval must be invalidated (unknown/ambiguous criterion or moved goal).
  const approvalStateDrift = (row, context) => {
    const scope = String(row?.scope ?? '').trim().toLowerCase();
    if (!AUTHZ_APPROVAL_STEP_SCOPES.has(scope)) return null;
    const binding = context && typeof context.binding === 'object' ? context.binding : null;
    if (!binding) return { code: 'approval/unbound', message: 'this step approval has no exact goal/revision binding; refusing it' };
    const target = resolveApprovalCriterionTarget(row.scope_id);
    if (!target.ok) return { code: 'approval/target-changed', message: 'the exact criterion step no longer resolves to one current goal revision — approval invalidated' };
    if (target.goalId !== binding.goalId || target.revision !== binding.revision || target.criterionHash !== binding.criterionHash) {
      return { code: 'approval/target-changed', message: 'the goal revision, criterion definition or target changed since the request — approval invalidated' };
    }
    return null;
  };
  // Pure capability read used by the Mission Control decoration; deciding
  // still re-runs this gate and may persist invalidation.
  const approvalCapability = (row, context, ctx) => {
    if (row.status !== 'pending') return { canDecide: false, reason: `status ${row.status}` };
    if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return { canDecide: false, reason: 'expired' };
    if (ctx) {
      let check;
      try { check = principalAuthz.check(ctx, { type: 'approval', id: row.id, action: 'approve' }); }
      catch { check = { allowed: false }; }
      if (!check.allowed) return { canDecide: false, reason: 'not authorized to approve this target' };
    }
    const drift = approvalStateDrift(row, context);
    if (drift) return { canDecide: false, reason: drift.code };
    return { canDecide: true, reason: null };
  };
  const decorateApprovalRow = (row, context, ctx) => {
    const request = context && typeof context.request === 'object' ? context.request : {};
    const binding = context && typeof context.binding === 'object' ? context.binding : null;
    const capability = approvalCapability(row, context, ctx);
    const stepScoped = AUTHZ_APPROVAL_STEP_SCOPES.has(String(row.scope ?? '').trim().toLowerCase());
    return {
      ...row,
      goalId: binding?.goalId ?? null,
      stepId: binding?.criterionId ?? (stepScoped ? row.scope_id : null),
      revision: binding?.revision ?? null,
      criterionHash: binding?.criterionHash ?? null,
      binding,
      contextRecorded: Boolean(context),
      impact: request.impact ?? null,
      cost: request.cost ?? null,
      alternatives: request.alternatives ?? null,
      rollback: request.rollback ?? null,
      environment: request.environment ?? null,
      workspaceId: request.workspaceId ?? null,
      operationDetail: request.operationDetail ?? null,
      highImpact: context?.highImpact === true || approvalHighImpact(row.kind, request),
      canDecide: capability.canDecide,
      decisionBlockedReason: capability.reason,
    };
  };

  // Backlogs have no w58 type: they are reachable only through scope_type /
  // scope_id. Only scopes that resolve to a w58 project/workspace are visible
  // to a non-owner session; unscoped scopes (owner/team/agent/custom or an
  // empty scopeId) stay with the DB instance owner (same legacy rule as the
  // route fallthrough). Archive state does not revoke scope access.
  const authzBacklogRequire = (c, ctx, row, action = 'read') => {
    if (!row) return authGateDeny(c, 404, 'authz/not-found', 'backlog not found for this principal');
    if (authIsInstanceOwner(ctx)) return null;
    const scopeType = String(row.scope_type ?? '');
    const scopeId = typeof row.scope_id === 'string' ? row.scope_id : '';
    if (scopeId) {
      if (scopeType === 'workspace' || scopeType === 'project') {
        return authzRequire(c, ctx, { type: scopeType, id: scopeId, action });
      }
      if (scopeType === 'repository') {
        const repo = db.prepare('SELECT project_id FROM repositories WHERE id = ?').get(scopeId);
        if (repo) return authzRequire(c, ctx, { type: 'project', id: repo.project_id, action });
      }
      if (scopeType === 'initiative') {
        const item = db.prepare('SELECT project_id, deleted_at FROM work_items WHERE id = ?').get(scopeId);
        if (item && !item.deleted_at) return authzRequire(c, ctx, { type: 'project', id: item.project_id, action });
      }
    }
    return authGateDeny(c, 404, 'authz/not-found', 'backlog not found for this principal');
  };
  const authzAccessibleBacklogIds = (ctx, action = 'read') => {
    const rows = db.prepare('SELECT id, scope_type, scope_id FROM backlogs').all();
    if (authIsInstanceOwner(ctx)) return rows.map((row) => row.id);
    const workspaces = new Set(authzAccessibleIds(ctx, 'workspace', action));
    const projects = new Set(authzAccessibleIds(ctx, 'project', action));
    const workItems = new Set(authzAccessibleIds(ctx, 'work_item', action));
    const repositories = new Set(db.prepare('SELECT id, project_id FROM repositories').all()
      .filter((repo) => projects.has(repo.project_id)).map((repo) => repo.id));
    const ids = [];
    for (const row of rows) {
      const scopeType = String(row.scope_type ?? '');
      const scopeId = typeof row.scope_id === 'string' ? row.scope_id : '';
      if (!scopeId) continue;
      if ((scopeType === 'workspace' && workspaces.has(scopeId))
        || (scopeType === 'project' && projects.has(scopeId))
        || (scopeType === 'repository' && repositories.has(scopeId))
        || (scopeType === 'initiative' && workItems.has(scopeId))) ids.push(row.id);
    }
    return ids;
  };
  // A backlog view's counts/total are computed by the service over every
  // prompt in that backlog. For a session principal recompute them over the
  // w58-accessible prompt ids so the count cannot reveal another tenant's rows.
  const backlogListView = (c, view) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx || !view) return view;
    const rows = db.prepare(`SELECT status, COUNT(*) AS c FROM prompt_runs
      WHERE backlog_id = ? AND id IN (SELECT value FROM json_each(?)) GROUP BY status`)
      .all(view.id, JSON.stringify(authzAccessibleIds(ctx, 'prompt', 'read')));
    const counts = Object.fromEntries(rows.map((row) => [row.status, Number(row.c)]));
    return { ...view, counts, total: rows.reduce((sum, row) => sum + Number(row.c), 0) };
  };
  const backlogListForRequest = (c, options = {}) => {
    const rows = backlogs.list(options);
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return rows;
    const allowed = new Set(authzAccessibleBacklogIds(ctx));
    return rows.filter((row) => allowed.has(row.id)).map((view) => backlogListView(c, view));
  };
  const backlogGetForRequest = (c, id) => {
    const view = backlogs.get(id);
    if (!view) return null;
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return view;
    if (!authzAccessibleBacklogIds(ctx).includes(id)) return null;
    return backlogListView(c, view);
  };
  // BacklogService.items() applies LIMIT inside SQL. For a session principal
  // the w58 prompt-id predicate is applied in SQL BEFORE that LIMIT (the same
  // mapping as the service's view), so an inaccessible prompt can never consume
  // a page slot or change the reported total.
  const backlogItemsForRequest = (c, { backlogId = null, projectId = null, includeArchived = false, limit = 500 } = {}) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return backlogs.items({ backlogId, projectId, includeArchived, limit });
    const args = [JSON.stringify(authzAccessibleIds(ctx, 'prompt', 'read'))];
    let sql = `SELECT p.*, b.name AS backlog_name FROM prompt_runs p
      LEFT JOIN backlogs b ON b.id = p.backlog_id
      WHERE p.id IN (SELECT value FROM json_each(?))`;
    if (backlogId) { sql += ' AND p.backlog_id = ?'; args.push(backlogId); }
    if (projectId) { sql += ' AND p.project_id = ?'; args.push(projectId); }
    if (!includeArchived) sql += ' AND (b.archived_at IS NULL OR b.id IS NULL)';
    sql += ' ORDER BY p.position ASC, p.created_at ASC LIMIT ?';
    args.push(Math.max(1, Math.min(2000, Number(limit) || 500)));
    return db.prepare(sql).all(...args).map((row) => ({
      id: row.id, title: row.title?.trim() || row.prompt_text.slice(0, 90), promptText: row.prompt_text, projectId: row.project_id,
      backlogId: row.backlog_id, backlogName: row.backlog_name ?? null, parentPromptId: row.parent_prompt_id ?? null,
      conversationId: row.conversation_id ?? null, status: row.status, ownerCategory: ownerCategoryFor(row.status),
      priority: row.priority, position: row.position, mode: row.mode, role: row.role ?? row.requested_role ?? null,
      model: row.model ?? null, provider: row.provider ?? null, scheduledFor: row.scheduled_for ?? null,
      dependencies: parseJsonLoose(row.dependencies_json || '[]', []), createdAt: row.created_at,
      updatedAt: row.updated_at ?? row.completed_at ?? row.created_at, version: row.version ?? 1, error: row.error ?? null,
    }));
  };
  // Artifacts.list() slices to 500 inside SQL before any caller-side filter.
  // Select the w58-visible artifact ids first (same order as the service) and
  // materialise their views so the filter is applied before that page limit.
  const artifactListForRequest = (c, { projectId = null, promptId = null, kind = null } = {}) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return artifacts.list({ projectId, promptId, kind });
    const args = [JSON.stringify(authzAccessibleIds(ctx, 'artifact', 'read'))];
    let sql = 'SELECT id FROM artifacts WHERE id IN (SELECT value FROM json_each(?))';
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (promptId) { sql += ' AND prompt_id = ?'; args.push(promptId); }
    if (kind) { sql += ' AND kind = ?'; args.push(kind); }
    sql += ' ORDER BY updated_at DESC, rowid DESC LIMIT 500';
    return db.prepare(sql).all(...args).map((row) => artifacts.get(row.id, { withContent: false }));
  };

  // Workspace listing stays on the legacy owner-scoped lifecycle service but the
  // returned rows are limited to the session principal's w58-accessible ids and
  // projectCount is recomputed from the filtered project collection (before any
  // count is reported). Legacy (no ctx) callers take the exact old code path.
  const workspaceListForRequest = (c, options = {}) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return workspaceLifecycle.list({ ...options, ownerId: bootstrap.owner.id });
    let rows;
    try { rows = workspaceLifecycle.list({ ...options, ownerId: ctx.principal.userId }); }
    catch (error) {
      if (!(error instanceof WorkspaceLifecycleError) || error.code !== 'workspace/owner-required') throw error;
      // Non-org_owner roles cannot call the legacy lifecycle service directly;
      // fall back to the bootstrap owner's rows and let w58 decide visibility.
      rows = workspaceLifecycle.list({ ...options, ownerId: bootstrap.owner.id });
    }
    // V6.4 §5: an explicit workspace share can grant w58 access to a workspace
    // outside the caller's legacy organizations. The owner-scoped lifecycle list
    // cannot see that row, so union the instance owner's rows before the w58
    // filter below (which remains the authority for what is returned).
    if (ctx.principal.userId !== bootstrap.owner.id) {
      try {
        const known = new Set(rows.map((workspace) => workspace.id));
        for (const workspace of workspaceLifecycle.list({ ...options, ownerId: bootstrap.owner.id })) {
          if (!known.has(workspace.id)) rows.push(workspace);
        }
      } catch (error) {
        if (!(error instanceof WorkspaceLifecycleError)) throw error;
      }
    }
    const allowedWorkspaces = new Set(authzAccessibleIds(ctx, 'workspace', 'read'));
    const allowedProjects = authzAccessibleIds(ctx, 'project', 'read');
    const counts = new Map();
    if (allowedProjects.length) {
      for (const row of db.prepare(`SELECT workspace_id AS workspaceId, COUNT(*) AS c FROM projects
        WHERE id IN (SELECT value FROM json_each(?)) GROUP BY workspace_id`).all(JSON.stringify(allowedProjects))) {
        counts.set(row.workspaceId, Number(row.c));
      }
    }
    return rows
      .filter((workspace) => allowedWorkspaces.has(workspace.id))
      .map((workspace) => ({ ...workspace, projectCount: counts.get(workspace.id) ?? 0 }));
  };
  const workspaceGetForRequest = (c, workspaceId) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return workspaceLifecycle.get({ ownerId: bootstrap.owner.id, workspaceId });
    try { return workspaceLifecycle.get({ ownerId: ctx.principal.userId, workspaceId }); }
    catch (error) {
      if (error instanceof WorkspaceLifecycleError && error.code === 'workspace/owner-required') {
        return workspaceLifecycle.get({ ownerId: bootstrap.owner.id, workspaceId });
      }
      if (!(error instanceof WorkspaceLifecycleError)) throw error;
      // Explicit share grant outside the caller's legacy organizations: the w58
      // gate has already authorized workspace `read`, so do not turn the
      // legacy owner-scoped 404 into a denial of the shared row.
      try { return workspaceLifecycle.get({ ownerId: bootstrap.owner.id, workspaceId }); }
      catch (fallbackError) {
        if (fallbackError instanceof WorkspaceLifecycleError) throw error;
        throw fallbackError;
      }
    }
  };

  // --- V6.4 §5 explicit resource shares (HTTP handlers) -----------------------
  // The actor account is derived only from the verified session principal
  // (`authContext`) or, in legacy unconfigured mode, from the bootstrap owner
  // account. Request body/query fields never select an actor.
  const shareHttpError = (c, status, code, message, details) => {
    c.header('cache-control', 'no-store');
    return c.json({ error: message, code, ...(details ? { details } : {}) }, status);
  };
  const shareRouteError = (c, error) => {
    if (error instanceof ResourceShareError) {
      c.header('cache-control', 'no-store');
      return c.json({
        error: error.message,
        code: error.code,
        ...(error.details && Object.keys(error.details).length ? { details: error.details } : {}),
      }, Number.isInteger(error.status) ? error.status : 400);
    }
    return shareHttpError(c, 500, 'shares/internal-error', 'share request failed');
  };
  // Legacy runtime (no auth configured): the bootstrap owner has no session. Its
  // normalized account/memberships are ensured lazily by the same idempotent
  // mapping used for accounts created after migration 0062 (never a new user or
  // first-user-admin path). Built-in ResourceShareService owner checks apply.
  const legacyShareActorAccountId = () => {
    const existing = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(bootstrap.owner.id);
    if (existing) return existing.id;
    return accountMigration.ensureAccountForUser(bootstrap.owner.id).id;
  };
  const shareServiceForRequest = (c) => {
    const context = c.get('authContext') ?? null;
    if (!context) return { service: resourceShareService, actorAccountId: legacyShareActorAccountId() };
    // Request-scoped hook closed over this request's DB-derived context: no
    // context is stored in module/instance state. w58 re-reads the session,
    // roles and (through shareProvider) the grants on every call, so a read-only
    // share cannot manage shares unless the grant explicitly lists `share`.
    const authorizeShare = (request) => {
      const type = request.resourceType === 'queue' ? 'prompt' : request.resourceType;
      if (principalAuthz.check(context, { type, id: request.resourceId, action: 'share' }).allowed !== true) return false;
      // V6.4 A06: `share` is management authority, not permission to mint an
      // action the delegate does not itself hold on that exact resource. A
      // create must list only actions the session principal can already
      // perform there (org_owner already holds every action). Revoke/list
      // only need the `share` action above.
      if (request.operation === 'create') {
        const actions = Array.isArray(request.actions) ? request.actions : [];
        if (actions.length === 0) return false;
        for (const action of actions) {
          if (principalAuthz.check(context, { type, id: request.resourceId, action }).allowed !== true) return false;
        }
      }
      return true;
    };
    return {
      service: new ResourceShareService(db, { now: () => new Date(authNowMs()), authorizeShare }),
      actorAccountId: context.principal.accountId,
    };
  };
  const readShareBody = async (c) => {
    const text = await c.req.text();
    if (!text.trim()) return {};
    let parsed;
    try { parsed = JSON.parse(text); } catch { return null; }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  };

  // ---------------------------------------------------------------------------
  // V6.4 A05 follow-up: request helpers for the remaining owner-only families.
  // A project id is read from the request only to name the explicit project
  // the route already requires; the principal comes from the verified session
  // (authContext) and the row's own owner column always wins for by-id routes.
  // None of these run for an unconfigured (session-free) runtime: handlers
  // call them only after checking c.get('authContext').
  // ---------------------------------------------------------------------------
  const authzRequestProjectId = (c, body) => {
    const fromBody = body && typeof body === 'object' && !Array.isArray(body)
      && typeof body.projectId === 'string' ? body.projectId.trim() : '';
    if (fromBody) return fromBody;
    const fromQuery = c.req.query('projectId');
    return typeof fromQuery === 'string' ? fromQuery.trim() : '';
  };

  // PermissionService.events() applies LIMIT before its JS project filter and
  // the legacy route always asks for bootstrap.owner's rows. For a session
  // principal the same LIMIT must run AFTER both the own-user predicate and the
  // project predicate (grant.project_id, else detail_json.projectId), so a
  // hidden row can never consume the page or change what the caller receives.
  const permissionEventsForRequest = (c, { projectId, limit = 100 } = {}) => {
    const bounded = Math.max(1, Math.min(500, Number(limit) || 100));
    const rows = db.prepare(`SELECT e.* FROM permission_events e
      LEFT JOIN permission_grants g ON g.id = e.grant_id
      WHERE e.user_id = ?
        AND COALESCE(g.project_id,
          CASE WHEN json_valid(e.detail_json) THEN json_extract(e.detail_json, '$.projectId') END) = ?
      ORDER BY e.created_at DESC, e.rowid DESC LIMIT ?`)
      .all(ownerIdForRequest(c), projectId, bounded);
    return rows.map((e) => {
      let detail = {};
      try { detail = JSON.parse(e.detail_json ?? '{}') ?? {}; } catch { detail = {}; }
      return {
        id: e.id, grantId: e.grant_id ?? null, userId: e.user_id ?? null,
        eventType: e.event_type, detail, createdAt: e.created_at,
      };
    });
  };

  // SpecService.list() LIMITs at 300 in SQL. For an unscoped session list the
  // top rows are merged from each w58-readable project (each project's own
  // top-300 window is a superset of its contribution to the global top-300),
  // then sliced once so no hidden project can consume a page slot.
  const specListForRequest = (c, { projectId = null, status = null } = {}) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx || projectId) return specs.list({ projectId, status });
    const rows = [];
    for (const id of authzAccessibleIds(ctx, 'project', 'read')) rows.push(...specs.list({ projectId: id, status }));
    rows.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))
      || String(b.id ?? '').localeCompare(String(a.id ?? '')));
    return rows.slice(0, 300);
  };

  // SessionHandoffService.list() has no project predicate and LIMITs at 200.
  // Same merge-then-slice rule for an unscoped session list: only readable
  // projects contribute rows, and the global top-200 is computed after that.
  const contextHandoffListForRequest = (c, { projectId = null, promptId = null, status = null } = {}) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx || projectId) return sessionHandoffs.list({ projectId, promptId, status });
    const rows = [];
    for (const id of authzAccessibleIds(ctx, 'project', 'read')) {
      rows.push(...sessionHandoffs.list({ projectId: id, promptId, status }));
    }
    rows.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))
      || (Number(b.version) || 0) - (Number(a.version) || 0));
    return rows.slice(0, 200);
  };

  // The spec service accepts APPROVE with the literal legacy actor sentinel
  // `'owner'` (the instance owner path, unchanged) or with an explicit
  // principal context that the route gate has authorized with the w58 project
  // `approve` action. A non-owner session is attributed to its verified user
  // id and `approved_by` / `changed_by` record that id (never a body value).
  const specActorForRequest = (c, body) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return body && typeof body === 'object' && typeof body.actor === 'string' ? body.actor : 'owner';
    return authIsInstanceOwner(ctx) ? 'owner' : ownerIdForRequest(c);
  };
  const specApprovalForRequest = (c, spec, actor) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx || authIsInstanceOwner(ctx)) return null;
    return {
      allowed: true, action: 'approve', projectId: spec.projectId,
      userId: actor, accountId: ctx.principal.accountId,
    };
  };

  // ---------------------------------------------------------------------------
  // V6.4 A05 follow-up: additive event ownership attribution (migration 0065).
  // model_promotion_events / plugin_events / commercial_events gained nullable
  // account/tenant/project (commercial also organization) columns. For every
  // session principal the predicate runs IN SQL BEFORE the query's LIMIT: only
  // rows explicitly attributed to the caller's own account, one of its
  // w58-readable projects, or (commercial) one of its readable organizations
  // are returned. NULL ownership never matches, so legacy rows remain visible
  // only on the session-free legacy runtime path. V6.5 A09 (D2): the instance
  // owner session uses exactly the same predicate and no longer gets a global
  // feed; only unconfigured auth (no authContext) keeps the legacy service path.
  // ---------------------------------------------------------------------------
  const eventRowIdCeiling = (table) => Number(db.prepare(`SELECT COALESCE(MAX(rowid), 0) AS m FROM ${table}`).get().m);

  const sessionActorForRequest = (c) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return null;
    return authIsInstanceOwner(ctx) ? 'owner' : ownerIdForRequest(c);
  };

  // Optional explicit project/organization scope named by an event-producing
  // mutation. Only a session principal gets ownership stamped; a scope id from
  // another tenant is rejected so a row can never be attributed to a foreign
  // scope. The legacy (session-free) path ignores these optional fields as before.
  const eventScopeForRequest = (c, body) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return { ok: true, projectId: null, organizationId: null };
    const requested = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    let projectId = null; let organizationId = null;
    const rawProject = typeof requested.projectId === 'string' ? requested.projectId.trim() : '';
    if (rawProject) {
      const row = db.prepare(`SELECT p.id, w.org_id FROM projects p
        JOIN workspaces w ON w.id = p.workspace_id
        JOIN organizations o ON o.id = w.org_id
        WHERE p.id = ? AND o.tenant_id = ?`).get(rawProject, ctx.principal.tenantId);
      if (!row) return { ok: false, error: 'projectId is not a project in the session tenant' };
      // Do not let a session stamp an event into a same-tenant project (or
      // organization) it cannot itself read: w58-readable scope only.
      if (!authzAccessibleIds(ctx, 'project', 'read').includes(row.id)) {
        return { ok: false, error: 'projectId is not accessible to this principal' };
      }
      projectId = row.id; organizationId = row.org_id;
    }
    const rawOrg = typeof requested.organizationId === 'string' ? requested.organizationId.trim() : '';
    if (rawOrg) {
      const row = db.prepare('SELECT id FROM organizations WHERE id = ? AND tenant_id = ?')
        .get(rawOrg, ctx.principal.tenantId);
      if (!row) return { ok: false, error: 'organizationId is not an organization in the session tenant' };
      if (!authzOrganizationIds(ctx).includes(rawOrg)) {
        return { ok: false, error: 'organizationId is not accessible to this principal' };
      }
      if (organizationId && organizationId !== rawOrg) return { ok: false, error: 'projectId and organizationId disagree' };
      organizationId = rawOrg;
    }
    return { ok: true, projectId, organizationId };
  };

  // One-time attribution of the row(s) created by the service call that just
  // finished. The service INSERT leaves ownership NULL; the migration-0065
  // trigger permits exactly this NULL -> attributed transition once (payload
  // columns stay byte-identical, attributed rows lock). Legacy rows (created
  // before this request) are outside the rowid window and are never touched.
  const stampModelPromotionEvents = (c, afterRowId, scope) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return;
    const ceiling = eventRowIdCeiling('model_promotion_events');
    if (ceiling <= afterRowId) return;
    db.prepare(`UPDATE model_promotion_events
      SET account_id = ?, tenant_id = ?, project_id = ?
      WHERE rowid > ? AND rowid <= ? AND account_id IS NULL AND tenant_id IS NULL AND project_id IS NULL`)
      .run(ctx.principal.accountId, ctx.principal.tenantId, scope?.projectId ?? null, afterRowId, ceiling);
  };

  const stampCommercialEvents = (c, afterRowId, scope) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return;
    const ceiling = eventRowIdCeiling('commercial_events');
    if (ceiling <= afterRowId) return;
    db.prepare(`UPDATE commercial_events
      SET account_id = ?, organization_id = ?, project_id = ?
      WHERE rowid > ? AND rowid <= ? AND account_id IS NULL AND organization_id IS NULL AND project_id IS NULL`)
      .run(ctx.principal.accountId, scope?.organizationId ?? null, scope?.projectId ?? null, afterRowId, ceiling);
  };

  const stampPluginEvents = (c, afterRowId) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return;
    const ceiling = eventRowIdCeiling('plugin_events');
    if (ceiling <= afterRowId) return;
    db.prepare(`UPDATE plugin_events SET account_id = ?, tenant_id = ?
      WHERE rowid > ? AND rowid <= ? AND account_id IS NULL AND tenant_id IS NULL`)
      .run(ctx.principal.accountId, ctx.principal.tenantId, afterRowId, ceiling);
  };

  const modelEvolutionEventsForRequest = (c, { taskCategory = null } = {}) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return modelEvolution.events({ taskCategory });
    const args = [ctx.principal.accountId, ctx.principal.tenantId,
      JSON.stringify(authzAccessibleIds(ctx, 'project', 'read'))];
    let sql = `SELECT id, task_category, type, from_identifier, to_identifier, review_id, actor, evidence, created_at
      FROM model_promotion_events
      WHERE ((account_id = ? AND (tenant_id IS NULL OR tenant_id = ?))
        OR (project_id IS NOT NULL AND project_id IN (SELECT value FROM json_each(?))))`;
    if (taskCategory) { sql += ' AND task_category = ?'; args.push(taskCategory); }
    sql += ' ORDER BY created_at ASC, rowid ASC LIMIT 500';
    return db.prepare(sql).all(...args);
  };

  const pluginEventsForRequest = (c, pluginId, { limit = 100 } = {}) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return plugins.events(pluginId, { limit });
    // Only events attributed to the caller's own account are visible. The plugin
    // registry itself stays instance-global/owner-only, so a missing or foreign
    // plugin yields the same empty list (no existence oracle).
    const bounded = Math.max(1, Math.min(500, Number(limit) || 100));
    const rows = db.prepare(`SELECT * FROM plugin_events
      WHERE plugin_id = ? AND account_id = ?
        AND (tenant_id IS NULL OR tenant_id = ?)
      ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(pluginId, ctx.principal.accountId, ctx.principal.tenantId, bounded);
    return rows.map((e) => ({
      id: e.id, pluginId: e.plugin_id, type: e.type,
      details: parseJsonLoose(e.details_json, {}), createdAt: e.created_at,
    }));
  };

  const commercialEventsForRequest = (c) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return commercial.listEvents({ tenantId: bootstrap.owner.tenant_id });
    const rows = db.prepare(`SELECT * FROM commercial_events
      WHERE tenant_id = ?
        AND (account_id = ?
          OR (organization_id IS NOT NULL AND organization_id IN (SELECT value FROM json_each(?)))
          OR (project_id IS NOT NULL AND project_id IN (SELECT value FROM json_each(?))))
      ORDER BY created_at ASC, rowid ASC LIMIT 500`)
      .all(ctx.principal.tenantId, ctx.principal.accountId,
        JSON.stringify(authzOrganizationIds(ctx)),
        JSON.stringify(authzAccessibleIds(ctx, 'project', 'read')));
    return rows.map((e) => {
      let detail = {};
      try { detail = JSON.parse(e.detail_json ?? '{}') ?? {}; } catch { detail = {}; }
      return { id: e.id, tenantId: e.tenant_id, type: e.type, actor: e.actor, detail, createdAt: e.created_at };
    });
  };

  // ---------------------------------------------------------------------------
  // V6.4 A05 custom startup-template ownership (migration 0066).
  // Built-in templates (builtin = 1, NULL ownership) stay shared static guidance
  // for every signed-in session. A custom row with verified ownership is
  // readable/manageable by its creator account and by an active org_owner or
  // org_admin of an organization in the template's tenant; legacy NULL-ownership
  // rows stay instance-owner-only (created_by free text is never consulted).
  // Explicit resource shares are not consulted and can never grant template
  // access. All checks below run only for a live verified session.
  // ---------------------------------------------------------------------------
  const templateRowOwnership = (id) => db.prepare(
    'SELECT id, builtin, account_id, tenant_id FROM startup_templates WHERE id = ?',
  ).get(id) ?? null;
  const templateHasVerifiedOwnership = (row) => Boolean(row
    && typeof row.account_id === 'string' && row.account_id
    && typeof row.tenant_id === 'string' && row.tenant_id);
  // Fresh DB role check over the same normalized membership tables/roles w58
  // uses. Only org_owner / org_admin qualify; an explicit share is not a
  // membership and never reaches this predicate.
  const templateTenantAdmin = (ctx, tenantId) => {
    if (!ctx || !tenantId || ctx.principal?.tenantId !== tenantId) return false;
    return Boolean(db.prepare(`SELECT 1 AS ok FROM shall_account_memberships m
      JOIN shall_account_membership_roles r ON r.membership_id = m.id
      JOIN organizations o ON o.id = m.organization_id
      JOIN shall_accounts a ON a.id = m.account_id AND a.status = 'active'
      JOIN users u ON u.id = a.user_id AND u.status = 'active'
      WHERE m.account_id = ? AND m.status = 'active'
        AND o.tenant_id = ? AND r.role IN ('org_owner', 'org_admin') LIMIT 1`)
      .get(ctx.principal.accountId, tenantId));
  };
  const templateVisibleToSession = (ctx, row) => {
    if (!row) return false;
    if (Number(row.builtin) === 1) return true;
    if (!templateHasVerifiedOwnership(row)) return authIsInstanceOwner(ctx); // legacy NULL ownership = owner-only
    if (row.tenant_id !== ctx.principal.tenantId) return false;
    if (row.account_id === ctx.principal.accountId) return true;
    return templateTenantAdmin(ctx, row.tenant_id);
  };
  const templateManageableBySession = (ctx, row) => {
    if (!row) return false;
    if (Number(row.builtin) === 1) return authIsInstanceOwner(ctx); // built-in mutations stay owner-only
    return templateVisibleToSession(ctx, row);
  };
  // Ownership/actor come only from the live session for template mutations;
  // caller-supplied accountId/tenantId/createdBy/actor are discarded. The
  // session-free legacy runtime keeps its old body createdBy behaviour but
  // never accepts caller-supplied ownership ids.
  const templateMutationInput = (c, body) => {
    const ctx = c.get('authContext') ?? null;
    const input = body && typeof body === 'object' && !Array.isArray(body) ? { ...body } : {};
    delete input.accountId;
    delete input.tenantId;
    if (!ctx) return input;
    const actor = sessionActorForRequest(c);
    input.createdBy = actor;
    input.actor = actor;
    input.accountId = ctx.principal.accountId;
    input.tenantId = ctx.principal.tenantId;
    return input;
  };

  // ---------------------------------------------------------------------------
  // V6.4 A05 last slice: tenant authority + ownership-derived session helpers.
  // Every helper below is reached only after the auth gate has admitted a live
  // session; a session-free (legacy) request keeps the original service paths.
  // ---------------------------------------------------------------------------
  // Tenant-wide commercial bookkeeping (editions / plan / overrides / overview)
  // is an org_owner-level `cost` authority inside the caller's OWN tenant.
  // w58 has no tenant resource type, so ask the same authorize() core for the
  // cost scope of each organization in that tenant (the role/action matrix is
  // AUTHZ_ROLE_ACTIONS: org_owner has cost, org_admin and lower do not, and an
  // explicit share never grants cost).
  const authzTenantCostAllowed = (ctx) => {
    const tenantId = ctx?.principal?.tenantId;
    if (!tenantId) return false;
    for (const row of db.prepare('SELECT id FROM organizations WHERE tenant_id = ?').all(tenantId)) {
      let decision = null;
      try { decision = principalAuthz.check(ctx, { type: 'cost', scope: { organizationId: row.id } }); } catch { decision = null; }
      if (decision && decision.allowed === true) return true;
    }
    return false;
  };
  const authzRequireTenantCost = (c, ctx) => (authzTenantCostAllowed(ctx) ? null
    : authGateDeny(c, 403, 'authz/forbidden',
      'commercial entitlement administration requires the cost authority for an organization in this tenant'));
  // The tenant whose commercial rows a request may read/write. Session: the
  // verified principal's own tenant (never bootstrap.owner's). Legacy: the
  // historical single-owner bootstrap tenant.
  const commercialTenantForRequest = (c) => c.get('authContext')?.principal?.tenantId ?? bootstrap.owner.tenant_id;

  // Model-evolution reviews carry only the legacy created_by text. In auth mode
  // a session-created review records the verified user (instance owner keeps
  // the legacy 'owner' sentinel), so that attribution is account-bound. In
  // addition, migration 0065 attributes model_promotion_events to an account
  // (tenant) or a project; a review referenced by an attributable event is
  // visible under the same predicate (read: w58-readable project; write:
  // w58-writable project). Visibility is applied in SQL before LIMIT 300.
  const MODEL_REVIEW_EVENT_ATTRIBUTION_SQL = `EXISTS (SELECT 1 FROM model_promotion_events e WHERE e.review_id = r.id
    AND ((e.account_id = ? AND (e.tenant_id IS NULL OR e.tenant_id = ?))
      OR (e.project_id IS NOT NULL AND e.project_id IN (SELECT value FROM json_each(?)))))`;
  const modelReviewOwnedBySession = (ctx, row) => row.created_by === ctx.principal.userId
    || (authIsInstanceOwner(ctx) && row.created_by === 'owner');
  const modelReviewEventAttributed = (ctx, reviewId, action = 'read') => Boolean(db.prepare(
    `SELECT 1 AS ok FROM model_promotion_events e WHERE e.review_id = ?
      AND ((e.account_id = ? AND (e.tenant_id IS NULL OR e.tenant_id = ?))
        OR (e.project_id IS NOT NULL AND e.project_id IN (SELECT value FROM json_each(?)))) LIMIT 1`,
  ).get(reviewId, ctx.principal.accountId, ctx.principal.tenantId,
    JSON.stringify(authzAccessibleIds(ctx, 'project', action))));
  const modelEvolutionReviewsForRequest = (c, { taskCategory = null, status = null } = {}) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return modelEvolution.listReviews({ taskCategory, status });
    const ownerClause = authIsInstanceOwner(ctx) ? "(r.created_by = ? OR r.created_by = 'owner')" : 'r.created_by = ?';
    const args = [ctx.principal.userId, ctx.principal.accountId, ctx.principal.tenantId,
      JSON.stringify(authzAccessibleIds(ctx, 'project', 'read'))];
    let sql = `SELECT r.id FROM model_evolution_reviews r WHERE (${ownerClause} OR ${MODEL_REVIEW_EVENT_ATTRIBUTION_SQL})`;
    if (taskCategory) { sql += ' AND r.task_category = ?'; args.push(taskCategory); }
    if (status) { sql += ' AND r.status = ?'; args.push(status); }
    sql += ' ORDER BY r.updated_at DESC LIMIT 300';
    return db.prepare(sql).all(...args).map((row) => modelEvolution.getReview(row.id)).filter(Boolean);
  };
  const modelEvolutionReviewAccessForRequest = (c, reviewId) => {
    const ctx = c.get('authContext') ?? null;
    const row = db.prepare('SELECT * FROM model_evolution_reviews WHERE id = ?').get(reviewId) ?? null;
    if (!ctx) return { row, exists: Boolean(row), readable: Boolean(row), writable: Boolean(row) };
    if (!row) return { row: null, exists: false, readable: false, writable: false };
    const owned = modelReviewOwnedBySession(ctx, row);
    return {
      row, exists: true,
      readable: owned || modelReviewEventAttributed(ctx, reviewId, 'read'),
      writable: owned || modelReviewEventAttributed(ctx, reviewId, 'write'),
    };
  };
  // model_champions is a global singleton per task_category (its review_id is
  // the review that last promoted it). A session sees only champion rows that
  // point at a readable review; a rolled-back champion (review_id NULL) or one
  // belonging to somebody else's review stays hidden. promote/rollback mutate
  // that singleton and stay owner-only.
  const modelEvolutionChampionsForRequest = (c) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return modelEvolution.champions();
    return modelEvolution.champions().filter((champion) => {
      if (!champion.review_id) return false;
      return modelEvolutionReviewAccessForRequest(c, champion.review_id).readable;
    });
  };
  const modelEvolutionSummaryForRequest = (c) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return modelEvolution.summary();
    const reviews = modelEvolutionReviewsForRequest(c);
    const champions = modelEvolutionChampionsForRequest(c);
    const byCategory = {}; const byStatus = {}; const byRecommendation = {};
    for (const review of reviews) {
      byCategory[review.taskCategory] = (byCategory[review.taskCategory] ?? 0) + 1;
      byStatus[review.status] = (byStatus[review.status] ?? 0) + 1;
      byRecommendation[review.recommendation] = (byRecommendation[review.recommendation] ?? 0) + 1;
    }
    return { reviews: reviews.length, byCategory, byStatus, byRecommendation, champions: champions.length };
  };

  // Built-in creative providers are static repository metadata (the same four
  // rows GameStudioService#ensureProviders seeds). Owner-registered custom
  // providers stay visible only to the instance owner; keep this id list in
  // sync with DEFAULT_PROVIDERS in packages/shall-product/src/gameStudio.js.
  const GAME_CREATIVE_BUILTIN_PROVIDER_IDS = new Set([
    'prov_shall_canvas', 'prov_shall_webaudio', 'prov_owner_assets', 'prov_external_marketplace',
  ]);
  const gameCreativeProvidersForRequest = (c) => {
    const list = gameStudio.listCreativeProviders();
    const ctx = c.get('authContext') ?? null;
    if (!ctx || authIsInstanceOwner(ctx)) return list;
    return list.filter((provider) => GAME_CREATIVE_BUILTIN_PROVIDER_IDS.has(provider.id));
  };

  // A session memory export is rebuilt from the w58-readable memory ids so a
  // revoked/rejected/expired row can never re-enter through includeDeleted=1
  // and the integrity digest is recomputed over the exact filtered payload
  // (the service's digest helper is not exported; this is its canonical JSON
  // serialisation + sha256 exactly).
  const memoryExportCanonical = (value) => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
    if (Array.isArray(value)) return `[${value.map((item) => memoryExportCanonical(item === undefined ? null : item)).join(',')}]`;
    return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${memoryExportCanonical(value[key])}`).join(',')}}`;
  };
  const memoryExportDigest = (payload) => createHash('sha256').update(memoryExportCanonical(payload)).digest('hex');

  // ---- V6.4 A05 remaining: personal-memory session scope ---------------------
  // A project-scoped memory row is reached through memory_entries.project_id ->
  // projects and the w58 project read/write actions. Rows whose project_id is
  // NULL (legacy personal/global_engineering rows) stay instance-owner-only: a
  // non-owner session never lists, reads, exports or mutates them. The instance
  // owner session keeps legacy management visibility (all statuses, NULL-project
  // rows) inside its w58-readable projects; only the session-free, auth
  // unconfigured runtime keeps the original global (all-tenant) behaviour.
  // Non-owner reads additionally exclude revoked/expired memory (same active
  // predicate as the w58 memory resource). Mutations are gated by project write
  // on the row's own project_id (never by a caller-supplied projectId).
  const memorySessionScope = (ctx) => {
    const projectIds = authzAccessibleIds(ctx, 'project', 'read');
    if (authIsInstanceOwner(ctx)) return { projectIds, includeUnscoped: true, activeOnly: false };
    return { projectIds, includeUnscoped: false, activeOnly: true };
  };
  const memoryRowIsRevoked = (row) => ['deleted', 'rejected', 'expired'].includes(String(row?.status ?? ''))
    || Boolean(row?.expires_at && Number.isFinite(Date.parse(row.expires_at)) && Date.parse(row.expires_at) <= Date.now());
  const memoryListForRequest = (c, filters) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return memory.list(filters);
    return memory.list({ ...filters, ...memorySessionScope(ctx) });
  };
  const memorySummaryForRequest = (c, projectId) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return memory.summary({ projectId });
    return memory.summary({ projectId, ...memorySessionScope(ctx) });
  };
  // The session actor is the verified user id (instance owner keeps the legacy
  // 'owner' sentinel); body actor/createdBy/approval fields are discarded.
  const memoryActorForRequest = (c, body) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return body && typeof body === 'object' && body.actor != null ? body.actor : 'owner';
    return sessionActorForRequest(c);
  };
  const memoryCreateInputForRequest = (c, body) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return body;
    const input = body && typeof body === 'object' && !Array.isArray(body) ? { ...body } : {};
    delete input.actor; delete input.owner; delete input.ownerId; delete input.accountId; delete input.tenantId;
    delete input.createdBy; delete input.approvedBy; delete input.approvedAt;
    input.createdBy = sessionActorForRequest(c);
    return input;
  };
  const memoryExportForRequest = (c, { projectId = null, scope = null, includeDeleted = false } = {}) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return memory.exportBundle({ projectId, scope, includeDeleted });
    const visibility = memorySessionScope(ctx);
    // activeOnly is unconditional for a session export: rejected/expired/
    // deleted memory can never re-enter through includeDeleted=1. The query is
    // restricted BEFORE the service's maxEntries/maxTotalVersions checks, and
    // the integrity digest is recomputed over exactly the returned payload.
    const bundle = memory.exportBundle({
      projectId, scope, includeDeleted: false,
      projectIds: visibility.projectIds, includeUnscoped: visibility.includeUnscoped, activeOnly: true,
    });
    const payload = {
      format: bundle.format, version: bundle.version, exportedAt: bundle.exportedAt,
      filters: { ...bundle.filters, includeDeleted: false }, entries: bundle.entries,
    };
    return { ...payload, integrity: { algorithm: 'sha256', digest: memoryExportDigest(payload) } };
  };

  // Per-request authorization after the session has been resolved. Unknown /
  // not-yet-wired routes fail closed for every principal except the DB instance
  // owner (who keeps the legacy single-owner behaviour). This is deliberately
  // default-deny: a newly added route can never silently inherit bootstrap.owner.
  const authGateAuthorizeRequest = async (c, ctx) => {
    const method = c.req.method.toUpperCase();
    const path = c.req.path;
    const read = method === 'GET' || method === 'HEAD';
    const decode = (value) => { try { return decodeURIComponent(value); } catch { return value; } };

    // Offline catalog metadata is static and shared by every signed-in
    // principal; it contains no owner rows. All other plugin/update routes stay
    // instance-owner-only (legacy fallthrough below) because their tables carry
    // no account/workspace ownership column.
    if (read && path === '/api/v1/plugins/catalog') return null;

    // ---- emergency controls ------------------------------------------------
    // A live session is required by the gate; EmergencyControlService then
    // re-authorizes the stop's own scope/principal on every read and mutation
    // (account/workspace/project/agent/task). It must not fall through to the
    // instance-owner-only default deny, or authorized non-owner members could
    // never stop their own task or workspace.
    if (path === '/api/v1/emergency' || path.startsWith('/api/v1/emergency/')) return null;

    // ---- V7 D3 mobile remote control (owner-managed desktop API) -------------
    // Every route here is strictly instance-owner-only: pairing issuance,
    // credential revocation, command inspection/acknowledgement and the host
    // bridge. Paired mobile credentials are NOT owner session cookies and are
    // never accepted by this owner gate (a mobile request is not mounted in
    // this slice). Signed-out callers already received 401 from the session
    // gate; a different signed-in account gets 403 here.
    if (path === '/api/v1/remote-control' || path.startsWith('/api/v1/remote-control/')) {
      if (authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/forbidden', 'remote control is restricted to the instance owner');
    }

    // ---- V6.4 §9 U04 capture consent (explicit Finder/screenshot preview) ---
    // Every route stays behind the w67 session gate. Handlers re-authorize the
    // verified principal against w58 on the preview's own workspace (write for
    // preview/consent/state changes, read for lookups) and scope list/audit to
    // previews this account created. Do not fall through to the instance-owner
    // default deny, or an explicitly shared workspace member could never preview.
    if (path === '/api/v1/capture' || path.startsWith('/api/v1/capture/')) return null;

    // ---- V6.4 O03 repair preview/apply/audit -------------------------------
    // These routes observe profile directories and mutate allow-listed files;
    // they are strictly instance-owner-only. A signed-in non-owner is denied
    // here (signed-out requests already got 401 from the session gate).
    if (path === '/api/v1/repairs' || path.startsWith('/api/v1/repairs/')) {
      if (authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/route-not-wired',
        'repair controls are restricted to the instance owner');
    }

    // ---- workspaces ---------------------------------------------------------
    if (path === '/api/v1/workspaces') {
      if (read) {
        const orgId = c.req.query('organizationId');
        if (orgId && !authzOrganizationIds(ctx).includes(orgId)) {
          return authGateDeny(c, 404, 'authz/not-found', 'organization not found for this principal');
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      if (body && typeof body === 'object' && !Array.isArray(body)
        && typeof body.organizationId === 'string' && body.organizationId.trim()
        && !authzOrganizationIds(ctx).includes(body.organizationId.trim())) {
        return authGateDeny(c, 404, 'authz/not-found', 'organization not found for this principal');
      }
      return null;
    }
    const workspaceMatch = /^\/api\/v1\/workspaces\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (workspaceMatch) {
      const workspaceId = decode(workspaceMatch[1]);
      const sub = workspaceMatch[2] ?? '';
      const action = read ? 'read'
        : method === 'DELETE' ? 'delete'
          : (method === 'PATCH' || ['archive', 'restore', 'default'].includes(sub)) ? 'manage'
            : 'write';
      const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action });
      if (denied) return denied;
      return null;
    }

    // ---- projects -----------------------------------------------------------
    if (path === '/api/v1/projects') {
      if (read) {
        const workspaceId = c.req.query('workspaceId');
        if (workspaceId) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        const queryWorkspaceId = c.req.query('workspaceId');
        const bodyWorkspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
        if (bodyWorkspaceId && queryWorkspaceId !== undefined && bodyWorkspaceId !== queryWorkspaceId) return null;
        const workspaceId = bodyWorkspaceId || (typeof queryWorkspaceId === 'string' ? queryWorkspaceId.trim() : '');
        if (workspaceId) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action: 'write' });
          if (denied) return denied;
        }
        if (typeof body.organizationId === 'string' && body.organizationId.trim()
          && !authzOrganizationIds(ctx).includes(body.organizationId.trim())) {
          return authGateDeny(c, 404, 'authz/not-found', 'organization not found for this principal');
        }
      }
      return null;
    }
    const projectMatch = /^\/api\/v1\/projects\/([^/]+)(?:\/.*)?$/.exec(path);
    if (projectMatch) {
      const projectId = decode(projectMatch[1]);
      const action = read ? (path.endsWith('/context/export') ? 'export' : 'read')
        : (method === 'DELETE' ? 'delete' : 'write');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action });
      if (denied) return denied;
      if (!read) {
        const body = await c.req.json().catch(() => null);
        if (body && typeof body === 'object' && !Array.isArray(body)) {
          if (typeof body.workspaceId === 'string' && body.workspaceId.trim()) {
            const workspaceDenied = authzRequire(c, ctx, { type: 'workspace', id: body.workspaceId.trim(), action: 'write' });
            if (workspaceDenied) return workspaceDenied;
          }
          if (typeof body.organizationId === 'string' && body.organizationId.trim()
            && !authzOrganizationIds(ctx).includes(body.organizationId.trim())) {
            return authGateDeny(c, 404, 'authz/not-found', 'organization not found for this principal');
          }
        }
      }
      return null;
    }

    // ---- conversations ------------------------------------------------------
    // V6.4 A06: conversations are a project child in the w58 parent chain. They
    // were previously left on the owner-only fallthrough, so a shared project
    // with write/execute could never create or edit its chats. List/create use
    // the explicit projectId (read/write on the parent project); by-id actions
    // use the conversation's own parent chain (delete only for the delete
    // action; every other mutation is a write). The handlers still enforce
    // that the conversation belongs to the explicit projectId they receive.
    if (path === '/api/v1/conversations') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        if (typeof body.projectId === 'string' && body.projectId.trim()) {
          const denied = authzRequire(c, ctx, { type: 'project', id: body.projectId.trim(), action: 'write' });
          if (denied) return denied;
        }
      }
      return null;
    }
    const conversationMatch = /^\/api\/v1\/conversations\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (conversationMatch) {
      const conversationId = decode(conversationMatch[1]);
      const sub = conversationMatch[2] ?? '';
      const action = read ? 'read' : (sub === 'delete' ? 'delete' : 'write');
      const denied = authzRequire(c, ctx, { type: 'conversation', id: conversationId, action });
      if (denied) return denied;
      return null;
    }

    // ---- prompts ------------------------------------------------------------
    if (path === '/api/v1/prompts') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        if (typeof body.projectId === 'string' && body.projectId.trim()) {
          const denied = authzRequire(c, ctx, { type: 'project', id: body.projectId.trim(), action: 'write' });
          if (denied) return denied;
        }
        if (typeof body.goalId === 'string' && body.goalId.trim()) {
          const goalDenied = authzRequire(c, ctx, { type: 'goal', id: body.goalId.trim(), action: 'write' });
          if (goalDenied) return goalDenied;
        }
      }
      return null;
    }
    const promptMatch = /^\/api\/v1\/prompts\/([^/]+)(?:\/.*)?$/.exec(path);
    if (promptMatch) {
      const promptId = decode(promptMatch[1]);
      const action = read ? 'read' : (path.endsWith('/send-now') ? 'execute' : 'write');
      const denied = authzRequire(c, ctx, { type: 'prompt', id: promptId, action });
      if (denied) return denied;
      // Moving a prompt into a backlog must also authorize that backlog's
      // owning scope (a prompt write alone must not link to a hidden backlog).
      if (!read && /^\/api\/v1\/prompts\/[^/]+\/backlog$/.test(path)) {
        const body = await c.req.json().catch(() => null);
        const backlogId = body && typeof body === 'object' && typeof body.backlogId === 'string' ? body.backlogId.trim() : '';
        if (backlogId) {
          const backlogRow = db.prepare('SELECT * FROM backlogs WHERE id = ?').get(backlogId);
          const backlogDenied = authzBacklogRequire(c, ctx, backlogRow, 'write');
          if (backlogDenied) return backlogDenied;
        }
      }
      return null;
    }

    // ---- goals --------------------------------------------------------------
    if (path === '/api/v1/goals') {
      if (read) {
        const workspaceId = c.req.query('workspaceId');
        if (workspaceId) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action: 'read' });
          if (denied) return denied;
        }
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        if (typeof body.projectId === 'string' && body.projectId.trim()) {
          const denied = authzRequire(c, ctx, { type: 'project', id: body.projectId.trim(), action: 'write' });
          if (denied) return denied;
        }
        if (typeof body.workspaceId === 'string' && body.workspaceId.trim()) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: body.workspaceId.trim(), action: 'write' });
          if (denied) return denied;
        }
      }
      return null;
    }
    const goalMatch = /^\/api\/v1\/goals\/([^/]+)(?:\/.*)?$/.exec(path);
    if (goalMatch) {
      const goalId = decode(goalMatch[1]);
      const action = read ? 'read'
        : (method === 'DELETE' || path.endsWith('/delete') ? 'delete' : 'write');
      const denied = authzRequire(c, ctx, { type: 'goal', id: goalId, action });
      if (denied) return denied;
      return null;
    }

    // ---- V6.6 B1 persistent schedules --------------------------------------
    // Schedules have no w58 resource type of their own: access is derived from
    // their owning workspace and (when project-bound) the project. List/create
    // scope comes from the explicit query/body ids; by-id routes resolve the
    // persisted row and authorize its project (or workspace). Preview is a
    // read-only calculation over the requested scope. Nothing bypasses w58.
    if (path === '/api/v1/schedules' || path === '/api/v1/schedules/preview') {
      const preview = path === '/api/v1/schedules/preview';
      if (read) {
        const workspaceId = c.req.query('workspaceId');
        if (workspaceId) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action: 'read' });
          if (denied) return denied;
        }
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      if (method === 'POST') {
        const body = await c.req.json().catch(() => null);
        if (body && typeof body === 'object' && !Array.isArray(body)) {
          const action = preview ? 'read' : 'write';
          if (typeof body.projectId === 'string' && body.projectId.trim()) {
            const denied = authzRequire(c, ctx, { type: 'project', id: body.projectId.trim(), action });
            if (denied) return denied;
          }
          if (typeof body.workspaceId === 'string' && body.workspaceId.trim()) {
            const denied = authzRequire(c, ctx, { type: 'workspace', id: body.workspaceId.trim(), action });
            if (denied) return denied;
          }
        }
        return null;
      }
    }
    const scheduleMatch = /^\/api\/v1\/schedules\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (scheduleMatch) {
      const scheduleId = decode(scheduleMatch[1]);
      const sub = scheduleMatch[2] ?? '';
      const scheduleRow = db.prepare('SELECT id, workspace_id, project_id FROM schedules WHERE id = ?').get(scheduleId);
      if (!scheduleRow) return authGateDeny(c, 404, 'authz/not-found', 'schedule not found for this principal');
      const action = read ? 'read'
        : (method === 'DELETE' || sub === 'delete' ? 'delete' : 'write');
      const target = scheduleRow.project_id != null
        ? { type: 'project', id: scheduleRow.project_id, action }
        : { type: 'workspace', id: scheduleRow.workspace_id, action };
      const denied = authzRequire(c, ctx, target);
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A07 work-item execution --------------------------------------
    // POST /api/v1/execute/:workItemId runs a provider for one canonical work
    // item through ExecutionService (the direct dispatch path, not the prompt
    // scheduler). It was previously on the instance-owner-only fallthrough. A
    // shared account may dispatch a work item only when its verified session
    // holds the explicit `execute` action on the item's own workspace AND
    // project, and the item itself is in its execute set. The target hierarchy
    // is derived ONLY from the work_items row named in the path (never from
    // body.projectId, body.workspaceId or any actor/owner/role field);
    // assertExecutionTarget then re-checks workspace/project access and that
    // the project belongs to that workspace. The handler still requires an
    // explicit body.projectId and re-reads the item through workItemInProject,
    // so the body can confirm the target but cannot retarget another project.
    // Read, write and share alone never imply execute. Revocation/expiry are
    // observed on this very next request because w58 re-reads the share rows.
    const executeMatch = /^\/api\/v1\/execute\/([^/]+)$/.exec(path);
    if (method === 'POST' && executeMatch) {
      const workItemId = decode(executeMatch[1]);
      const workItem = db.prepare('SELECT id, project_id, deleted_at FROM work_items WHERE id = ?').get(workItemId);
      if (!workItem || workItem.deleted_at) {
        return authGateDeny(c, 404, 'authz/not-found', 'work item not found for this principal');
      }
      const itemProject = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(workItem.project_id);
      if (!itemProject) return authGateDeny(c, 404, 'authz/not-found', 'work item not found for this principal');
      try {
        principalAuthz.assertExecutionTarget(ctx, {
          workspaceId: itemProject.workspace_id, projectId: itemProject.id, action: 'execute',
        });
      } catch (error) {
        // w58's anti-oracle rule answers 404 when the principal holds no
        // grant/role for the action. If the principal can already READ this
        // work item (a read or read+write share), an execute refusal is not an
        // existence oracle: answer the clearer 403. Unshared and cross-tenant
        // targets (not readable) keep the original 404.
        if (error instanceof PrincipalAuthorizationError && error.code === 'authz/not-found'
          && principalAuthz.check(ctx, { type: 'work_item', id: workItemId, action: 'read' }).allowed === true) {
          return authGateDeny(c, 403, 'authz/forbidden',
            'the shared execute action is required on the work item project and workspace',
            { details: { type: 'work_item', id: workItemId, action: 'execute' } });
        }
        return authzErrorResponse(c, error);
      }
      // A workspace/project share covers descendants, but authorizing the
      // concrete work item too keeps a future share-scope change fail-closed.
      const workItemDenied = authzRequire(c, ctx, { type: 'work_item', id: workItemId, action: 'execute' });
      if (workItemDenied) return workItemDenied;
      // The declared projectId (body or query; body wins when both are
      // present) may only repeat the item's real project. A missing projectId
      // is left to the handler's existing 400; a different value is an
      // explicit execution-target mismatch, not a retarget. workspaceId is
      // never an execution input (the workspace comes from the project row),
      // but a contradictory one is refused rather than silently ignored.
      const body = await c.req.json().catch(() => null);
      const bodyObject = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
      const bodyProject = bodyObject && typeof bodyObject.projectId === 'string' ? bodyObject.projectId.trim() : '';
      const queryProject = typeof c.req.query('projectId') === 'string' ? c.req.query('projectId').trim() : '';
      const declaredProject = bodyProject || queryProject;
      if (declaredProject && declaredProject !== workItem.project_id) {
        return authGateDeny(c, 409, 'authz/execution-target-mismatch',
          'projectId does not match the work item project',
          { details: { projectId: declaredProject, workItemId } });
      }
      const declaredWorkspace = bodyObject && typeof bodyObject.workspaceId === 'string' ? bodyObject.workspaceId.trim() : '';
      if (declaredWorkspace && declaredWorkspace !== itemProject.workspace_id) {
        return authGateDeny(c, 409, 'authz/project-workspace-mismatch',
          'workspaceId does not match the work item project workspace',
          { details: { workspaceId: declaredWorkspace, projectId: itemProject.id } });
      }
      return null;
    }

    // ---- V6.4 §5 explicit resource shares ----------------------------------
    // Signed-out requests have already been rejected with 401 by the session
    // gate above. The handlers derive the actor only from this verified session
    // context and authorize each share operation against the named resource
    // with w58's `share` action (via ResourceShareService's authorizeShare
    // hook). Returning null here keeps these routes reachable for any signed-in
    // principal so that check — not the instance-owner-only fallthrough — runs.
    if (read && (path === '/api/v1/shares' || path === '/api/v1/shares/mine' || path === '/api/v1/shares/audit')) return null;
    if (method === 'POST' && (path === '/api/v1/shares' || /^\/api\/v1\/shares\/[^/]+\/revoke$/.test(path))) return null;

    // ---- V6.4 A05: artifacts + attachment files ----------------------------
    if (path === '/api/v1/artifacts') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        const promptId = c.req.query('promptId');
        if (promptId) {
          const denied = authzRequire(c, ctx, { type: 'prompt', id: promptId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      if (method === 'POST') {
        const body = await c.req.json().catch(() => null);
        const bodyObject = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
        const projectId = typeof bodyObject.projectId === 'string' ? bodyObject.projectId.trim() : '';
        const promptId = typeof bodyObject.promptId === 'string' ? bodyObject.promptId.trim() : '';
        if (!projectId && !promptId) {
          return authGateDeny(c, 403, 'authz/unscoped-resource', 'artifact requires an authorized projectId or promptId parent');
        }
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
          if (denied) return denied;
        }
        if (promptId) {
          const denied = authzRequire(c, ctx, { type: 'prompt', id: promptId, action: 'write' });
          if (denied) return denied;
        }
        if (projectId && promptId) {
          const prompt = db.prepare('SELECT project_id FROM prompt_runs WHERE id = ?').get(promptId);
          if (prompt && prompt.project_id !== projectId) {
            return authGateDeny(c, 409, 'authz/inconsistent-parent', 'artifact projectId and promptId parents disagree');
          }
        }
        return null;
      }
    }
    const artifactMatch = /^\/api\/v1\/artifacts\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (artifactMatch) {
      const artifactId = decode(artifactMatch[1]);
      const sub = artifactMatch[2] ?? '';
      const action = read ? (sub === 'download' ? 'export' : 'read') : (method === 'DELETE' ? 'delete' : 'write');
      const denied = authzRequire(c, ctx, { type: 'artifact', id: artifactId, action });
      if (denied) return denied;
      return null;
    }
    if (path === '/api/v1/attachments' && method === 'POST') {
      // The projectId is a multipart/form field, so the handler parses the body
      // and runs the same w58 project-write check before writing bytes.
      return null;
    }
    const attachmentFileMatch = /^\/api\/v1\/attachments\/([^/]+)\/file$/.exec(path);
    if (read && attachmentFileMatch) {
      const attachmentId = decode(attachmentFileMatch[1]);
      const attachment = db.prepare('SELECT project_id FROM attachments WHERE id = ?').get(attachmentId);
      if (!attachment) {
        return authGateDeny(c, 404, 'authz/not-found', 'attachment not found for this principal',
          { details: { type: 'attachment', id: attachmentId } });
      }
      const denied = authzRequire(c, ctx, { type: 'project', id: attachment.project_id, action: 'read' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05: game projects (and their asset/build children) ----------
    if (path === '/api/v1/game-studio/games') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      if (method === 'POST') {
        const body = await c.req.json().catch(() => null);
        const projectId = body && typeof body === 'object' && !Array.isArray(body) && typeof body.projectId === 'string'
          ? body.projectId.trim() : '';
        if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a game project');
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
        if (denied) return denied;
        return null;
      }
    }
    const gameMatch = /^\/api\/v1\/game-studio\/games\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (gameMatch) {
      const gameId = decode(gameMatch[1]);
      const tail = gameMatch[2] ?? '';
      let action = 'read';
      if (!read) {
        if (tail === 'godot-export' || tail === 'godot-macos-export') action = 'export';
        else if (tail === 'budget' || tail === 'cost-checks') action = 'cost';
        else if (/^gdd\/[^/]+\/approve$/.test(tail)) action = 'approve';
        else action = 'write';
      } else if (tail === 'budget' || tail === 'cost-events') action = 'cost';
      const denied = authzRequire(c, ctx, { type: 'game', id: gameId, action });
      if (denied) return denied;
      return null;
    }
    const gameAssetMatch = /^\/api\/v1\/game-studio\/assets\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (gameAssetMatch) {
      const assetId = decode(gameAssetMatch[1]);
      const sub = gameAssetMatch[2] ?? '';
      const asset = db.prepare('SELECT game_id FROM game_creative_assets WHERE id = ?').get(assetId);
      if (!asset) {
        return authGateDeny(c, 404, 'authz/not-found', 'game asset not found for this principal',
          { details: { type: 'game-asset', id: assetId } });
      }
      const action = read ? 'read' : (sub === 'approve' ? 'approve' : 'write');
      const denied = authzRequire(c, ctx, { type: 'game', id: asset.game_id, action });
      if (denied) return denied;
      return null;
    }
    const gameBuildMatch = /^\/api\/v1\/game-studio\/builds\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (gameBuildMatch) {
      const buildId = decode(gameBuildMatch[1]);
      const sub = gameBuildMatch[2] ?? '';
      const build = db.prepare('SELECT game_id FROM game_build_jobs WHERE id = ?').get(buildId);
      if (!build) {
        return authGateDeny(c, 404, 'authz/not-found', 'game build not found for this principal',
          { details: { type: 'game-build', id: buildId } });
      }
      const action = read ? 'read' : (sub === 'run' ? 'execute' : 'write');
      const denied = authzRequire(c, ctx, { type: 'game', id: build.game_id, action });
      if (denied) return denied;
      return null;
    }
    // Exported Godot Web scaffold files are game-scoped static data.
    const godotWebMatch = /^\/godot-web\/([^/]+)\/[^/]+$/.exec(path);
    if (read && godotWebMatch) {
      const denied = authzRequire(c, ctx, { type: 'game', id: decode(godotWebMatch[1]), action: 'read' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05: approvals ------------------------------------------------
    if (path === '/api/v1/approvals') {
      if (read) return null; // the handler filters by readable approval ids
      if (method === 'POST') {
        const body = await c.req.json().catch(() => null);
        const bodyObject = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
        const denied = authzApprovalTargetRequire(c, ctx, bodyObject.scope, bodyObject.scopeId, 'write');
        if (denied) return denied;
        return null;
      }
    }
    const approvalDecideMatch = /^\/api\/v1\/approvals\/([^/]+)\/decide$/.exec(path);
    if (method === 'POST' && approvalDecideMatch) {
      const denied = authzRequire(c, ctx, { type: 'approval', id: decode(approvalDecideMatch[1]), action: 'approve' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05: queue / backlog views ------------------------------------
    if (path === '/api/v1/backlogs') {
      if (read) return null; // the handler filters by accessible backlog scope and recomputes counts
      if (method === 'POST') {
        const body = await c.req.json().catch(() => null);
        const bodyObject = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
        const row = { scope_type: bodyObject.scopeType ?? 'workspace', scope_id: bodyObject.scopeId ?? null };
        const denied = authzBacklogRequire(c, ctx, row, 'write');
        if (denied) return denied;
        return null;
      }
    }
    if (method === 'POST' && path === '/api/v1/backlogs/reorder') {
      const body = await c.req.json().catch(() => null);
      const ids = body && Array.isArray(body.ids) ? body.ids : [];
      for (const raw of ids) {
        if (typeof raw !== 'string') continue;
        const row = db.prepare('SELECT * FROM backlogs WHERE id = ?').get(raw);
        const denied = authzBacklogRequire(c, ctx, row, 'write');
        if (denied) return denied;
      }
      return null;
    }
    const backlogMatch = /^\/api\/v1\/backlogs\/([^/]+)(?:\/(archive|restore))?$/.exec(path);
    if (backlogMatch) {
      const backlogId = decode(backlogMatch[1]);
      const row = db.prepare('SELECT * FROM backlogs WHERE id = ?').get(backlogId);
      const action = read ? 'read' : (method === 'DELETE' ? 'delete' : 'write');
      const denied = authzBacklogRequire(c, ctx, row, action);
      if (denied) return denied;
      return null;
    }
    if (read && path === '/api/v1/backlog/items') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      const backlogId = c.req.query('backlogId');
      if (backlogId) {
        const row = db.prepare('SELECT * FROM backlogs WHERE id = ?').get(backlogId);
        const denied = authzBacklogRequire(c, ctx, row, 'read');
        if (denied) return denied;
      }
      return null;
    }
    // Read-only work-item board / waiting / history views (the queue read model
    // for work items). They all require an explicit projectId and are scoped to
    // that project; mutations stay on the existing route fallthrough.
    const flowReadMatch = /^\/api\/v1\/flow\/(?:board|board-full|waiting|[^/]+(?:\/(?:history|dod|team|routing))?)$/.exec(path);
    if (read && flowReadMatch) {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }

    // ---- V6.4 A05: search (knowledge + context-graph) -----------------------
    if (read && (path === '/api/v1/knowledge/search' || path === '/api/v1/context-graph/search')) {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }

    // ---- V6.4 A05: costs / exports -----------------------------------------
    // game budget/cost routes are mapped to w58's `cost` action above (org_owner
    // only by role matrix; org_admin does not get it). Named export routes are
    // mapped to the `export` action on their actual owning resource.
    if (read && path === '/api/v1/knowledge/export') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'export' });
        if (denied) return denied;
      }
      return null;
    }
    const handoffExportMatch = /^\/api\/v1\/handoffs\/([^/]+)\/export$/.exec(path);
    if (read && handoffExportMatch) {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'export' });
        if (denied) return denied;
      }
      return null;
    }
    const specExportMatch = /^\/api\/v1\/specs\/([^/]+)\/export$/.exec(path);
    if (read && specExportMatch) {
      const spec = db.prepare('SELECT project_id FROM specifications WHERE id = ?').get(decode(specExportMatch[1]));
      if (!spec) return authGateDeny(c, 404, 'authz/not-found', 'specification not found for this principal');
      const denied = authzRequire(c, ctx, { type: 'project', id: spec.project_id, action: 'export' });
      if (denied) return denied;
      return null;
    }
    const designExportMatch = /^\/api\/v1\/design\/systems\/([^/]+)\/tokens\/export$/.exec(path);
    if (read && designExportMatch) {
      const system = db.prepare('SELECT project_id FROM design_systems WHERE id = ?').get(decode(designExportMatch[1]));
      if (!system) return authGateDeny(c, 404, 'authz/not-found', 'design system not found for this principal');
      const denied = authzRequire(c, ctx, { type: 'project', id: system.project_id, action: 'export' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05: devices (user-owned only) --------------------------------
    // The list handler returns only devices owned by the session user, filtered
    // by w58's readable device ids. Pairing/enrollment bind to that same user
    // (ownerIdForRequest) and carry no cross-account rows. Per-device actions
    // require the `write` action on the device (owner only by w58's rule; an
    // org owner/admin is never granted another user's device).
    if (path === '/api/v1/devices' && read) return null;
    if (method === 'POST' && (path === '/api/v1/devices/pairing' || path === '/api/v1/devices/enroll')) return null;
    const deviceActionMatch = /^\/api\/v1\/devices\/([^/]+)\/(heartbeat|revoke)$/.exec(path);
    if (method === 'POST' && deviceActionMatch) {
      const denied = authzRequire(c, ctx, { type: 'device', id: decode(deviceActionMatch[1]), action: 'write' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05: audit / events --------------------------------------------
    // Read-only event stream of a session handoff: the handoff_packages row
    // owns project_id, so reading its event trail requires project read.
    const handoffEventsMatch = /^\/api\/v1\/context-handoffs\/([^/]+)\/events$/.exec(path);
    if (read && handoffEventsMatch) {
      const handoff = db.prepare('SELECT project_id FROM handoff_packages WHERE id = ?').get(decode(handoffEventsMatch[1]));
      if (!handoff) return authGateDeny(c, 404, 'authz/not-found', 'handoff not found for this principal');
      const denied = authzRequire(c, ctx, { type: 'project', id: handoff.project_id, action: 'read' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 follow-up: knowledge routes --------------------------------
    // Categories are static metadata; every other knowledge write/read names an
    // explicit project in body/query (search/export were wired in w104 above).
    if (read && path === '/api/v1/knowledge/categories') return null;
    if (path === '/api/v1/knowledge' || path.startsWith('/api/v1/knowledge/')) {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a knowledge mutation');
      const action = path.endsWith('/delete') || path === '/api/v1/knowledge/retention/apply' ? 'delete' : 'write';
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 follow-up: flow / collaboration mutations -------------------
    // Every flow mutation names an explicit projectId (body preferred, query
    // fallback) and the handler then requires the work item to belong to that
    // project. Soft delete needs the delete action; every other mutation is
    // write. A read-only share or a read-only role never reaches these.
    const flowMutationMatch = /^\/api\/v1\/flow\/([^/]+)\/(route-role|transition|assign|route|delete|restore|decompose)$/.exec(path);
    if (!read && flowMutationMatch) {
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a flow mutation');
      const action = flowMutationMatch[2] === 'delete' ? 'delete' : 'write';
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action });
      if (denied) return denied;
      return null;
    }
    if (read && /^\/api\/v1\/flow\/[^/]+\/timeline$/.test(path)) {
      const projectId = c.req.query('projectId');
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a flow timeline');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
      if (denied) return denied;
      return null;
    }
    if (path === '/api/v1/collab/events' || path === '/api/v1/collab/feed') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for the collaboration feed');
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
        return null;
      }
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a collaboration event');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 follow-up: smart specs --------------------------------------
    if (path === '/api/v1/specs' || path.startsWith('/api/v1/specs/')) {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
          return null;
        }
        if (path === '/api/v1/specs') return null; // handler merges readable projects for a session
        const specIdMatch = /^\/api\/v1\/specs\/([^/]+)/.exec(path);
        if (specIdMatch) {
          const spec = db.prepare('SELECT project_id FROM specifications WHERE id = ?').get(decode(specIdMatch[1]));
          if (!spec) return authGateDeny(c, 404, 'authz/not-found', 'specification not found for this principal');
          const denied = authzRequire(c, ctx, { type: 'project', id: spec.project_id, action: 'read' });
          if (denied) return denied;
          return null;
        }
      } else if (path === '/api/v1/specs') {
        const body = await c.req.json().catch(() => null);
        const projectId = authzRequestProjectId(c, body);
        if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a specification');
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
        if (denied) return denied;
        return null;
      } else {
        const specMutationMatch = /^\/api\/v1\/specs\/([^/]+)(?:\/(transition|mission))?$/.exec(path);
        if (specMutationMatch) {
          const spec = db.prepare('SELECT project_id FROM specifications WHERE id = ?').get(decode(specMutationMatch[1]));
          if (!spec) return authGateDeny(c, 404, 'authz/not-found', 'specification not found for this principal');
          const body = await c.req.json().catch(() => null);
          // APPROVE is a distinct w58 authority for a session principal: it
          // needs `approve` on the row's own project (the roles/actions matrix
          // lives in AUTHZ_ROLE_ACTIONS, so org_admin and approver roles pass
          // while an engineer or a read/write-only share does not). Every
          // other transition keeps project `write`. The instance owner keeps
          // the legacy path (project `write` + the `owner` actor sentinel).
          const approving = specMutationMatch[2] === 'transition'
            && body && typeof body === 'object' && !Array.isArray(body) && body.to === 'APPROVE'
            && !authIsInstanceOwner(ctx);
          const denied = authzRequire(c, ctx, { type: 'project', id: spec.project_id, action: approving ? 'approve' : 'write' });
          if (denied) return denied;
          return null;
        }
      }
    }

    // ---- V6.4 A05 follow-up: design studio ------------------------------------
    if (path === '/api/v1/design/systems' || path.startsWith('/api/v1/design/')) {
      if (path === '/api/v1/design/systems') {
        if (read) {
          const projectId = c.req.query('projectId');
          if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for design systems');
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
          return null;
        }
        const body = await c.req.json().catch(() => null);
        const projectId = authzRequestProjectId(c, body);
        if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a design system');
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: method === 'DELETE' ? 'delete' : 'write' });
        if (denied) return denied;
        return null;
      }
      const componentMatch = /^\/api\/v1\/design\/components\/([^/]+)\/update$/.exec(path);
      if (componentMatch) {
        const row = db.prepare(`SELECT s.project_id AS project_id FROM design_components c
          JOIN design_systems s ON s.id = c.system_id WHERE c.id = ?`).get(decode(componentMatch[1]));
        if (!row) return authGateDeny(c, 404, 'authz/not-found', 'design component not found for this principal');
        const denied = authzRequire(c, ctx, { type: 'project', id: row.project_id, action: read ? 'read' : 'write' });
        if (denied) return denied;
        return null;
      }
      const annotationMatch = /^\/api\/v1\/design\/annotations\/([^/]+)\/status$/.exec(path);
      if (annotationMatch) {
        const row = db.prepare('SELECT project_id FROM design_annotations WHERE id = ?').get(decode(annotationMatch[1]));
        if (!row) return authGateDeny(c, 404, 'authz/not-found', 'design annotation not found for this principal');
        const denied = authzRequire(c, ctx, { type: 'project', id: row.project_id, action: read ? 'read' : 'write' });
        if (denied) return denied;
        return null;
      }
      const designSystemMatch = /^\/api\/v1\/design\/systems\/([^/]+)(?:\/(.*))?$/.exec(path);
      if (designSystemMatch) {
        const tail = designSystemMatch[2] ?? '';
        const system = db.prepare('SELECT project_id FROM design_systems WHERE id = ?').get(decode(designSystemMatch[1]));
        if (!system) return authGateDeny(c, 404, 'authz/not-found', 'design system not found for this principal');
        if (read) {
          if (tail === 'tokens/diff') {
            const against = c.req.query('against');
            if (!against) return null; // handler answers 400
            const other = db.prepare('SELECT project_id FROM design_systems WHERE id = ?').get(against);
            if (!other) return authGateDeny(c, 404, 'authz/not-found', 'design system not found for this principal');
            let denied = authzRequire(c, ctx, { type: 'project', id: system.project_id, action: 'read' });
            if (denied) return denied;
            denied = authzRequire(c, ctx, { type: 'project', id: other.project_id, action: 'read' });
            if (denied) return denied;
            return null;
          }
          const action = tail === 'tokens/export' ? 'export' : 'read';
          const denied = authzRequire(c, ctx, { type: 'project', id: system.project_id, action });
          if (denied) return denied;
          return null;
        }
        const action = tail === 'approve' ? 'approve' : (method === 'DELETE' ? 'delete' : 'write');
        const denied = authzRequire(c, ctx, { type: 'project', id: system.project_id, action });
        if (denied) return denied;
        return null;
      }
    }

    // ---- V6.4 A05 follow-up: agent handoffs (agent_handoffs.project_id) -------
    if (path === '/api/v1/handoffs') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a handoff');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
      if (denied) return denied;
      return null;
    }
    if (path === '/api/v1/handoffs/summary') {
      const projectId = c.req.query('projectId');
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a handoff summary');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
      if (denied) return denied;
      return null;
    }
    const agentHandoffMatch = /^\/api\/v1\/handoffs\/([^/]+)(?:\/(import|cancel|open))?$/.exec(path);
    if (agentHandoffMatch) {
      const row = db.prepare('SELECT project_id FROM agent_handoffs WHERE id = ?').get(decode(agentHandoffMatch[1]));
      if (!row) return authGateDeny(c, 404, 'authz/not-found', 'handoff not found for this principal');
      const action = read ? 'read' : 'write';
      const denied = authzRequire(c, ctx, { type: 'project', id: row.project_id, action });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 follow-up: session handoff packages -------------------------
    if (path === '/api/v1/context-handoffs') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null; // handler filters/merges readable projects for a session
      }
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a context handoff');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
      if (denied) return denied;
      return null;
    }
    const contextHandoffMatch = /^\/api\/v1\/context-handoffs\/([^/]+)(?:\/(claim|revoke|verify))?$/.exec(path);
    if (contextHandoffMatch) {
      const packageRow = db.prepare('SELECT project_id FROM handoff_packages WHERE id = ?').get(decode(contextHandoffMatch[1]));
      if (!packageRow) return authGateDeny(c, 404, 'authz/not-found', 'handoff not found for this principal');
      const denied = authzRequire(c, ctx, {
        type: 'project', id: packageRow.project_id, action: read ? 'read' : 'write',
      });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 template ownership (migration 0066) --------------------------
    // Built-in templates stay shared static guidance for every signed-in
    // session (mutation of a built-in template stays instance-owner-only). A
    // custom template is visible/manageable by the verified account that created
    // it (account_id) and by an active same-tenant org_owner / org_admin; legacy
    // NULL-ownership rows stay instance-owner-only. Explicit project/workspace
    // read or write shares never grant access here.
    if (read && path === '/api/v1/templates') return null; // handler filters the catalogue for the session
    if (!read && (path === '/api/v1/templates' || path === '/api/v1/templates/import')) return null; // live session creates its own row
    const templateReadMatch = read
      ? /^\/api\/v1\/templates\/([^/]+)(?:\/(?:preview|export|scaffold|scaffold\/export))?$/.exec(path)
      : null;
    const templateMutateMatch = !read
      ? /^\/api\/v1\/templates\/([^/]+)\/(versions|duplicate|instantiate)$/.exec(path)
      : null;
    if (templateReadMatch || templateMutateMatch) {
      const match = templateReadMatch ?? templateMutateMatch;
      const template = templateRowOwnership(decode(match[1]));
      if (!template) {
        // The instance owner keeps its old handler-produced 404; every other
        // session gets the same authz/not-found answer as any unknown id.
        if (authIsInstanceOwner(ctx)) return null;
        return authGateDeny(c, 404, 'authz/not-found', 'template not found for this principal');
      }
      const allowed = templateReadMatch
        ? templateVisibleToSession(ctx, template)
        : templateManageableBySession(ctx, template);
      if (!allowed) {
        if (templateMutateMatch && Number(template.builtin) === 1) {
          return authGateDeny(c, 403, 'authz/forbidden', 'built-in template mutations are restricted to the instance owner');
        }
        // A legacy NULL-ownership row has no tenant to compare: hide it from
        // every non-owner session (no existence oracle), like a foreign row.
        const hidden = !templateHasVerifiedOwnership(template)
          || template.tenant_id !== ctx.principal.tenantId;
        return hidden
          ? authGateDeny(c, 404, 'authz/not-found', 'template not found for this principal')
          : authGateDeny(c, 403, 'authz/forbidden', 'this custom template belongs to its creator account');
      }
      if (templateMutateMatch && match[2] === 'instantiate') {
        // Instantiating creates a project in the explicit target workspace, so
        // the same w58 workspace write action the project-create route needs is
        // checked here before the handler resolves the workspace.
        const body = await c.req.json().catch(() => null);
        const bodyWorkspaceId = body && typeof body === 'object' && !Array.isArray(body)
          && typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
        const queryWorkspaceId = typeof c.req.query('workspaceId') === 'string'
          ? c.req.query('workspaceId').trim() : '';
        const workspaceId = bodyWorkspaceId || queryWorkspaceId;
        if (workspaceId) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action: 'write' });
          if (denied) return denied;
        }
      }
      return null;
    }

    // ---- V6.4 A05 follow-up: outcome economics --------------------------------
    // Explicit projectId keeps the project predicate in SQL before the
    // service's LIMIT 1000. An unscoped (cross-project) list is scoped to rows
    // attributed to the caller's own session actor (created_by = the verified
    // user id, or the legacy 'owner' sentinel for the instance owner) in SQL
    // BEFORE LIMIT 1000. Cost-bearing reads/writes need the w58 `cost` action,
    // which is org_owner-only by role and never granted by a read/write share;
    // an unscoped usage list additionally needs a tenant cost authority.
    if (path === '/api/v1/outcome-economics/outcomes' || path === '/api/v1/outcome-economics/usage') {
      const usage = path.endsWith('/usage');
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: usage ? 'cost' : 'read' });
          if (denied) return denied;
          return null;
        }
        if (usage && !authzTenantCostAllowed(ctx)) {
          return authGateDeny(c, 403, 'authz/forbidden',
            'unscoped usage requires the cost authority for an organization in this tenant');
        }
        return null; // handler filters by the session actor's own created_by
      } else {
        const body = await c.req.json().catch(() => null);
        const projectId = authzRequestProjectId(c, body);
        if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for an outcome-economics record');
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: usage ? 'cost' : 'write' });
        if (denied) return denied;
        return null;
      }
    }
    if (path === '/api/v1/outcome-economics/analytics' || path === '/api/v1/outcome-economics/joins') {
      const projectId = c.req.query('projectId');
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for outcome analytics');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'cost' });
      if (denied) return denied;
      return null;
    }
    if (path === '/api/v1/outcome-economics/usage/capture') {
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for usage capture');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'cost' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 follow-up: permissions read lists ---------------------------
    // Grants / revoke-all stay owner-only by design: Full Admin Access is an
    // owner-granted authority and w58 has no action that delegates granting it.
    // A session principal only ever sees its own proposals/audit rows.
    if (read && path === '/api/v1/permissions/status') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }
    if (read && path === '/api/v1/permission-proposals') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null; // handler scopes to the verified session user
    }
    const proposalMatch = /^\/api\/v1\/permission-proposals\/([^/]+)(?:\/(decide))?$/.exec(path);
    if (proposalMatch) {
      const proposalRow = db.prepare('SELECT project_id, user_id FROM permission_proposals WHERE id = ?')
        .get(decode(proposalMatch[1]));
      if (!proposalRow || (proposalRow.user_id !== ownerIdForRequest(c) && !authIsInstanceOwner(ctx))) {
        return authGateDeny(c, 404, 'authz/not-found', 'permission proposal not found for this principal');
      }
      const action = proposalMatch[2] === 'decide' ? 'approve' : 'read';
      const denied = authzRequire(c, ctx, { type: 'project', id: proposalRow.project_id, action });
      if (denied) return denied;
      return null;
    }
    if (read && path === '/api/v1/permissions/audit') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
        return null;
      }
      // Unscoped (no projectId) audit: the handler passes the verified session
      // user to permissions.events(), whose SQL predicate is `user_id = ?`
      // BEFORE LIMIT. Only the caller's own rows are returned, so this is safe
      // without a project column. Grants / revoke-all remain owner-only.
      return null;
    }

    // ---- V6.4 A05 follow-up: game role catalogue (read) ------------------------
    // game_workforce_roles is the built-in, static role catalogue. With a gameId
    // the per-game assignment overlay is returned, so that call must hold game
    // read (the /games/:id/workforce route is already gated by gameMatch).
    if (read && path === '/api/v1/game-studio/workforce/roles') {
      const gameId = c.req.query('gameId');
      if (gameId) {
        const denied = authzRequire(c, ctx, { type: 'game', id: gameId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }

    // ---- V6.4 A05 follow-up: attributed event feeds (migration 0065) ----------
    // These three event lists are safe to open to any signed-in principal because
    // their handlers put the ownership predicate IN SQL BEFORE the query's LIMIT:
    // only rows explicitly attributed to the caller's account / a readable
    // project / a readable organization are returned. Legacy rows with NULL
    // ownership never match and stay visible only on the instance-owner legacy
    // path. Plugin registry/config, plugin mutators and model-evolution
    // promote/rollback stay on the instance-owner fallthrough.
    if (read && (path === '/api/v1/model-evolution/events' || path === '/api/v1/commercial/events')) return null;
    if (read && /^\/api\/v1\/plugins\/[^/]+\/events$/.test(path)) return null;

    // ---- V6.4 A05 last slice: model-evolution reviews/champions/summary ----
    // A session review records the verified user (owner keeps the 'owner'
    // sentinel) and is also attributed through the migration-0065 promotion
    // events that reference it (account/tenant or w58-readable project). The
    // list predicate runs in SQL before LIMIT 300. Mutations need the stronger
    // (own user or write-level project) attribution. `promote` and `rollback`
    // mutate the global model_champions singleton per task_category and stay
    // owner-only on the fallthrough below.
    if (method === 'POST' && path === '/api/v1/model-evolution/reviews') return null;
    if (read && (path === '/api/v1/model-evolution/reviews'
      || path === '/api/v1/model-evolution/champions'
      || path === '/api/v1/model-evolution/summary')) return null;
    const modelReviewReadMatch = /^\/api\/v1\/model-evolution\/reviews\/([^/]+)$/.exec(path);
    if (read && modelReviewReadMatch) {
      const access = modelEvolutionReviewAccessForRequest(c, decode(modelReviewReadMatch[1]));
      if (!access.readable) {
        return authGateDeny(c, 404, 'authz/not-found', 'model evolution review not found for this principal');
      }
      return null;
    }
    const modelReviewWriteMatch = /^\/api\/v1\/model-evolution\/reviews\/([^/]+)\/(measurements|evaluate)$/.exec(path);
    if (method === 'POST' && modelReviewWriteMatch) {
      const access = modelEvolutionReviewAccessForRequest(c, decode(modelReviewWriteMatch[1]));
      if (!access.readable) {
        return authGateDeny(c, 404, 'authz/not-found', 'model evolution review not found for this principal');
      }
      if (!access.writable) {
        return authGateDeny(c, 403, 'authz/forbidden', 'this review is readable but not writable by this principal');
      }
      return null;
    }

    // ---- V6.4 A05 last slice: shared static game catalogues -----------------
    // The engine adapter names and the built-in creative-provider rows are
    // static repository metadata (like the built-in game role catalogue) and
    // carry no owner rows: any signed-in principal may read them. Detected
    // engine registry rows (local install paths/configured state) and
    // owner-registered custom providers are filtered out in the handlers for a
    // non-owner, and all engine/provider mutators stay owner-only below.
    if (read && path === '/api/v1/game-studio/engines') return null;
    if (read && path === '/api/v1/game-studio/creative-providers') return null;

    // ---- V6.4 A05 last slice: context graph (all rows are project-scoped) ---
    // context_nodes / context_edges carry project_id and the service already
    // filters every query by it (index canonical reads are project-filtered
    // too). Reads need project read; index/link need project write. The search
    // route was wired earlier and is unaffected.
    if (method === 'POST' && path === '/api/v1/context-graph/index') {
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for context-graph indexing');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
      if (denied) return denied;
      return null;
    }
    if (method === 'POST' && path === '/api/v1/context-graph/links') {
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a context-graph link');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
      if (denied) return denied;
      return null;
    }
    const contextNodeMatch = /^\/api\/v1\/context-graph\/nodes\/([^/]+)$/.exec(path);
    if (read && contextNodeMatch) {
      const node = db.prepare('SELECT project_id FROM context_nodes WHERE id = ?').get(decode(contextNodeMatch[1]));
      if (!node) return authGateDeny(c, 404, 'authz/not-found', 'context node not found for this principal');
      const denied = authzRequire(c, ctx, { type: 'project', id: node.project_id, action: 'read' });
      if (denied) return denied;
      return null;
    }
    if (read && /^\/api\/v1\/context-graph\/(preview|summary|nodes|edges|impact)$/.test(path)) {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null; // missing projectId keeps the handler's existing 400
    }

    // ---- V6.4 A05 last slice: commercial entitlement bookkeeping ------------
    // Templates are static product metadata. Every other commercial read and
    // own-tenant mutator is gated by the caller's w58 `cost` authority on an
    // organization in its OWN tenant (org_owner only; org_admin/lower and
    // explicit shares never get cost). Handlers use the session tenant, never
    // bootstrap.owner's tenant. The commercial/events feed keeps its earlier
    // account/org/project predicate and is not widened by this block.
    if (read && path === '/api/v1/commercial/templates') return null;
    if (read && (path === '/api/v1/commercial/editions' || path === '/api/v1/commercial/plan'
      || path === '/api/v1/commercial/overview' || path === '/api/v1/commercial/check')) {
      const denied = authzRequireTenantCost(c, ctx);
      if (denied) return denied;
      return null;
    }
    if (method === 'POST' && (path === '/api/v1/commercial/editions' || path === '/api/v1/commercial/plan'
      || path === '/api/v1/commercial/overrides' || path === '/api/v1/commercial/overrides/clear')) {
      const denied = authzRequireTenantCost(c, ctx);
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 remaining: personal-memory routes (project-scoped) --------
    // Every memory row with a project_id is authorized through its OWN project:
    // reads need w58 project read, mutators need project write. Rows with a
    // NULL project_id stay instance-owner-only (404 for any other session).
    // Explicit-project export keeps its stronger project `export` gate; the
    // unscoped bundle is now admitted for sessions too and filtered to the same
    // readable project set in the handler (includeDeleted forced false and the
    // digest re-signed). memory/import and any other memory path stay on the
    // owner-only fallthrough below.
    if (read && path === '/api/v1/memory') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }
    if (read && (path === '/api/v1/memory/summary' || path === '/api/v1/memory/resolve' || path === '/api/v1/memory/retrieve')) {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null; // a missing projectId keeps the handler's existing 400 / scoped summary
    }
    if (read && path === '/api/v1/memory/export') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'export' });
        if (denied) return denied;
      }
      return null; // session export is always filtered + re-digested in the handler
    }
    if (method === 'POST' && path === '/api/v1/memory') {
      const body = await c.req.json().catch(() => null);
      const projectId = body && typeof body === 'object' && !Array.isArray(body)
        && typeof body.projectId === 'string' ? body.projectId.trim() : '';
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
        if (denied) return denied;
        return null;
      }
      if (authIsInstanceOwner(ctx)) return null; // legacy NULL-project memory creation
      return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required to create memory for a shared project');
    }
    const memoryRowMatch = /^\/api\/v1\/memory\/([^/]+)(?:\/versions)?$/.exec(path);
    if (memoryRowMatch && (read || method === 'PATCH')) {
      const row = db.prepare('SELECT id, project_id, status, expires_at FROM memory_entries WHERE id = ?').get(decode(memoryRowMatch[1]));
      if (!row) {
        if (authIsInstanceOwner(ctx)) return null; // owner keeps the handler's old 404
        return authGateDeny(c, 404, 'authz/not-found', 'memory not found for this principal');
      }
      if (row.project_id == null) {
        if (authIsInstanceOwner(ctx)) return null; // NULL-project rows = instance-owner-only
        return authGateDeny(c, 404, 'authz/not-found', 'memory not found for this principal');
      }
      const denied = authzRequire(c, ctx, { type: 'project', id: row.project_id, action: read ? 'read' : 'write' });
      if (denied) return denied;
      if (read && !authIsInstanceOwner(ctx) && memoryRowIsRevoked(row)) {
        return authGateDeny(c, 404, 'authz/not-found', 'memory not found for this principal');
      }
      return null;
    }
    const memoryMutationMatch = /^\/api\/v1\/memory\/([^/]+)\/(approve|reject|delete)$/.exec(path);
    if (method === 'POST' && memoryMutationMatch) {
      const row = db.prepare('SELECT id, project_id FROM memory_entries WHERE id = ?').get(decode(memoryMutationMatch[1]));
      if (!row) {
        if (authIsInstanceOwner(ctx)) return null;
        return authGateDeny(c, 404, 'authz/not-found', 'memory not found for this principal');
      }
      if (row.project_id == null) {
        if (authIsInstanceOwner(ctx)) return null;
        return authGateDeny(c, 404, 'authz/not-found', 'memory not found for this principal');
      }
      const denied = authzRequire(c, ctx, { type: 'project', id: row.project_id, action: 'write' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.5 A09 D2: principal-scoped state summary and progress ----------
    // Both handlers now compute counts / lists from the caller's w58-accessible
    // projects (never a global table COUNT(*)). They are readable by any signed
    // in session, and the instance owner is no exception: an owner session only
    // sees its own account / readable projects / own devices / accessible
    // approvals. `/progress` with an explicit projectId additionally needs w58
    // project read BEFORE the handler runs, so a foreign (or cross-tenant) id is
    // a 404 authz/not-found and a read share works as intended. Session-free
    // (unconfigured auth) requests never reach this gate and keep the legacy
    // global behaviour.
    if (read && path === '/api/v1/state/summary') return null;
    if (read && path === '/api/v1/progress') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }

    // ---- V6.5 A05 follow-up: project-scoped notifications --------------------
    // notifications carry no owner column: NOTIFICATION_SCOPE_SQL in the
    // handlers attributes each row only through a ref_id that resolves to a row
    // of the EXPLICIT project. Every session principal — including the instance
    // owner, who used to reach the legacy handler for ANY projectId — must hold
    // w58 project `read` for that explicit project. A project read share makes
    // its notifications readable; foreign/cross-tenant ids are 404 authz.
    // Signed-out callers were already rejected by the session gate above and
    // legacy (unconfigured) mode skips this gate entirely, so its behaviour is
    // unchanged. A missing projectId is left to the handler's existing 400.
    if (read && path === '/api/v1/notifications') {
      const projectId = c.req.query('projectId');
      if (!projectId) return null;
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
      if (denied) return denied;
      return null;
    }
    if (method === 'POST' && (path === '/api/v1/notifications/read-all'
      || /^\/api\/v1\/notifications\/[^/]+\/read$/.test(path))) {
      const body = await c.req.json().catch(() => null);
      const bodyProjectId = body && typeof body === 'object' && !Array.isArray(body)
        && typeof body.projectId === 'string' ? body.projectId.trim() : '';
      const queryProjectId = c.req.query('projectId');
      if (bodyProjectId && typeof queryProjectId === 'string' && queryProjectId.trim()
        && bodyProjectId !== queryProjectId.trim()) {
        return authGateDeny(c, 400, 'authz/invalid-request', 'projectId in query and body must match');
      }
      const projectId = bodyProjectId || (typeof queryProjectId === 'string' ? queryProjectId.trim() : '');
      if (!projectId) return null;
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 O01 offline outbox ------------------------------------------
    // A live session is still required by the gate above when auth is
    // configured. Every outbox handler resolves the per-principal service and
    // re-authorizes the explicit scope / stored entry against w58 before it
    // reads or mutates anything, so this family never falls through to the
    // instance-owner-only default deny.
    // Only the exact wired shapes pass; any other outbox-prefixed path keeps
    // the instance-owner default (no prefix-based bypass of the fallthrough).
    if (path === '/api/v1/outbox' || path === '/api/v1/outbox/events'
      || path === '/api/v1/outbox/flush' || path === '/api/v1/outbox/pause'
      || path === '/api/v1/outbox/resume' || path === '/api/v1/outbox/gate'
      || /^\/api\/v1\/outbox\/[^/]+\/resolve$/.test(path)
      || /^\/api\/v1\/outbox\/[^/]+\/attachments\/[^/]+\/progress$/.test(path)) return null;

    // ---- V6.5 A06 D3: per-account plugin provider connections ----------------
    // Connection records are owned by the authenticated principal's userId
    // (`scope.userKey` is always server-derived from the session principal by
    // the handlers) and by an explicit validated workspace. The w67 gate now
    // admits any signed-in account, but only through w58 workspace access:
    //   * list / status .................. workspace `read` (explicit ?workspaceId=)
    //   * begin / disconnect / default ... workspace `write` (body.workspaceId)
    //   * callback ........................ workspace `write` for the
    //     state-indexed attempt AND attempt.userKey === principal userId
    // An omitted workspaceId keeps the handler's existing default resolution
    // (the caller's own default workspace), exactly as for the instance owner.
    // The instance owner is NOT a wildcard: it only ever sees its own userKey.
    // Legacy (auth unconfigured) never reaches this gate.
    if (read && (path === '/api/v1/plugins/connections' || path === '/api/v1/plugins/connections/status')) {
      const workspaceId = c.req.query('workspaceId');
      if (typeof workspaceId === 'string' && workspaceId.trim()) {
        const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId.trim(), action: 'read' });
        if (denied) return denied;
      }
      return null;
    }
    if (method === 'POST' && /^\/api\/v1\/plugins\/connections\/[^/]+\/(?:begin|disconnect|default)$/.test(path)) {
      const body = await c.req.json().catch(() => null);
      const workspaceId = body && typeof body === 'object' && !Array.isArray(body) ? body.workspaceId : undefined;
      if (typeof workspaceId === 'string' && workspaceId.trim()) {
        const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId.trim(), action: 'write' });
        if (denied) return denied;
      }
      return null;
    }
    if (read && /^\/api\/v1\/plugins\/connections\/[^/]+\/callback$/.test(path)) {
      const state = c.req.query('state');
      let indexed = typeof state === 'string' && state
        ? pluginConnectionAttempts.get(pluginConnectionStateHash(state)) ?? null
        : null;
      // An entry past lifecycle retention is left to the handler's normal
      // state_mismatch/attempt_expired outcome (never a fresh authz oracle).
      if (indexed && !(indexed.expiresAtMs + 60 * 60 * 1000 >= pluginConnectionNowMs())) indexed = null;
      if (indexed) {
        if (indexed.entry?.userKey !== ctx.principal?.userId) {
          return authGateDeny(c, 403, 'authz/forbidden', 'this connection attempt belongs to another account');
        }
        const denied = authzRequire(c, ctx, { type: 'workspace', id: indexed.entry.workspaceId, action: 'write' });
        if (denied) return denied;
      }
      return null;
    }

    // Everything not explicitly wired above keeps legacy behaviour ONLY for the
    // DB instance owner account. Other signed-in accounts fail closed instead
    // of silently executing handlers that still reference bootstrap.owner.
    if (authIsInstanceOwner(ctx)) return null;
    return authGateDeny(c, 403, 'authz/route-not-wired',
      'this route is restricted to the instance owner until per-principal authorization is wired');
  };

  // --- Explicit project scope (P0-009) ---------------------------------------
  // Every project-scoped API names its target project on the request. The
  // active_project navigation setting is never an authorization input, and a
  // missing explicit target is refused rather than inferred.
  const explicitProject = (rawProjectId) => {
    const projectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : '';
    if (!projectId) return { status: 400, error: 'projectId is required for this project-scoped operation' };
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!project) return { status: 404, error: 'project not found' };
    return { project, projectId: project.id };
  };
  // Mutations accept the target in the JSON body or the query string; when
  // both are supplied they must agree (no ambiguous scope).
  const scopedProject = (c, body) => {
    const q = c.req.query('projectId');
    const b = body && typeof body.projectId === 'string' ? body.projectId : undefined;
    if (q != null && b != null && q !== b) return { status: 400, error: 'projectId in query and body must match' };
    return explicitProject(b ?? q);
  };
  const workItemInProject = (id, projectId) =>
    db.prepare('SELECT * FROM work_items WHERE id = ? AND project_id = ?').get(id, projectId) ?? null;
  // Notifications carry no project column; ownership is derived only from a
  // ref_id that resolves to a row owned by the explicit project (or to the
  // project itself). Unattributed platform notifications are not returned by a
  // project-scoped list — ref_ids cannot be used to read across projects.
  const NOTIFICATION_SCOPE_SQL = `EXISTS (
    SELECT 1 WHERE n.ref_id = ?
    UNION ALL SELECT 1 FROM work_items w WHERE w.id = n.ref_id AND w.project_id = ?
    UNION ALL SELECT 1 FROM prompt_runs pr WHERE pr.id = n.ref_id AND pr.project_id = ?
    UNION ALL SELECT 1 FROM knowledge_records kr WHERE kr.id = n.ref_id AND kr.project_id = ?
    UNION ALL SELECT 1 FROM agent_handoffs ah WHERE ah.id = n.ref_id AND ah.project_id = ?
    UNION ALL SELECT 1 FROM repositories rp WHERE rp.id = n.ref_id AND rp.project_id = ?
    UNION ALL SELECT 1 FROM agent_events ae WHERE ae.id = n.ref_id
      AND (ae.project_id = ? OR EXISTS (SELECT 1 FROM work_items we WHERE we.id = ae.work_item_id AND we.project_id = ?))
    UNION ALL SELECT 1 FROM approvals ap WHERE ap.id = n.ref_id
      AND ((ap.scope = 'project' AND ap.scope_id = ?)
        OR (ap.scope = 'work_item' AND EXISTS (SELECT 1 FROM work_items wa WHERE wa.id = ap.scope_id AND wa.project_id = ?)))
  )`;
  const notificationScopeArgs = (projectId) => [
    projectId, projectId, projectId, projectId, projectId,
    projectId, projectId, projectId, projectId, projectId,
  ];

  // Local API trust fence. Loopback hostnames are the default; any other host
  // requires explicit configuration. Unsafe browser origins are refused, and
  // when SHALL_API_TOKEN is set every data API requires that bearer token.
  const extraHosts = new Set(String(process.env.SHALL_ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
  const trustedOrigins = new Set(String(process.env.SHALL_TRUSTED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  const loopbackHostname = (name) => name === 'localhost' || name === '::1' || /^127(?:\.\d{1,3}){3}$/.test(name);
  app.use('*', async (c, next) => {
    const hostHeader = c.req.header('host') ?? '';
    if (hostHeader) {
      let hostname;
      try { hostname = new URL(`http://${hostHeader}`).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { hostname = ''; }
      if (!hostname || (!loopbackHostname(hostname) && !extraHosts.has(hostname) && !extraHosts.has(hostHeader.toLowerCase()))) {
        return c.json({ error: 'host not allowed' }, 403);
      }
    }
    const method = c.req.method.toUpperCase();
    const origin = c.req.header('origin');
    if (origin) {
      let parsed = null;
      try { parsed = new URL(origin); } catch { /* rejected below */ }
      const sameOrigin = parsed && hostHeader && parsed.host.toLowerCase() === hostHeader.toLowerCase();
      if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || (!sameOrigin && !trustedOrigins.has(origin))) {
        return c.json({ error: 'origin not allowed' }, 403);
      }
    }
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && c.req.header('sec-fetch-site') === 'cross-site') {
      return c.json({ error: 'cross-site request refused' }, 403);
    }
    // V6.4: caller-supplied identity/owner/role headers are never accepted, on
    // any route, even when accompanied by a valid first-party session cookie.
    try { assertNoSelfAssertedIdentityHeaders(c.req.raw.headers); }
    catch (error) {
      return c.json({ error: error.message, code: error.code ?? 'principal/self-asserted-identity' }, error.status ?? 400);
    }
    // Auth routes establish their own browser session (PKCE/state + HttpOnly
    // SameSite=Strict cookie), so the optional static API-token fence does not
    // apply to them. They remain behind the host/origin/cross-site fences.
    const authRoute = c.req.path === '/api/v1/auth' || c.req.path.startsWith('/api/v1/auth/');
    const requiredToken = process.env.SHALL_API_TOKEN;
    // V7 D3 paired-device routes have their own per-device scoped credential
    // (Authorization: Bearer <device credential>) and must not be gated by the
    // optional static first-party API token. The host/origin/cross-site fences
    // above still apply, and the owner session gate is bypassed only for these
    // exact public prefixes below.
    const isRemoteMobileApi = c.req.path === '/api/v1/remote-mobile' || c.req.path.startsWith('/api/v1/remote-mobile/');
    if (requiredToken && c.req.path.startsWith('/api/') && !['/api/v1/health', '/api/v1/readiness'].includes(c.req.path) && !authRoute && !isRemoteMobileApi) {
      const supplied = c.req.header('authorization')?.startsWith('Bearer ')
        ? c.req.header('authorization').slice(7)
        : c.req.header('x-shall-token') ?? '';
      const a = Buffer.from(supplied), b = Buffer.from(requiredToken);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return c.json({ error: 'unauthorized' }, 401);
    }
    // V6.4 §5: when auth is configured (or the gated loopback test mode is on),
    // every non-public data route requires a live first-party session and a
    // DB-derived principal. Auth routes keep their own (optional-cookie) rules;
    // health/readiness/brand/static/validation stay public. With auth
    // unconfigured this whole block is skipped: legacy local behaviour is intact.
    if (authRouteGateEnabled) {
      const path = c.req.path;
      const isAuthRoute = path === '/api/v1/auth' || path.startsWith('/api/v1/auth/');
      // Bundled plugin icons are static, data-free artwork: only exact manifest
      // URLs (e.g. /plugin-icons/git.svg) join the public path set. Data APIs
      // and the catalog/adapters endpoints still require a session here.
      // V7 D3 paired-device surface: the /remote/ page + manifest + service
      // worker are public shell assets; /api/v1/remote-mobile/* is NEVER
      // authenticated by the owner session cookie — each handler requires its
      // own device bearer credential (or the ephemeral claim-session token).
      const isRemoteMobilePath = path === '/remote' || path.startsWith('/remote/')
        || path === '/api/v1/remote-mobile' || path.startsWith('/api/v1/remote-mobile/');
      const isPublicPath = authPublicPaths.has(path) || authPublicApiPaths.has(path) || isAuthRoute
        || PLUGIN_ICON_PUBLIC_PATHS.has(path) || isRemoteMobilePath;
      if (!isPublicPath) {
        const token = getCookie(c, AUTH_SESSION_COOKIE);
        let context = null;
        let sessionFailure = token ? null : { status: 401, code: 'auth/not-signed-in', message: 'not signed in' };
        if (token) {
          try { context = principalAuthz.resolveSession(token); }
          catch (error) {
            // A server-confirmed lock keeps its cookie and is distinguishable from
            // an ordinary sign-out: 423 + session/locked on data routes (the auth
            // lifecycle routes keep their documented 401/w54 contract).
            const lockedRow = authSessionRowByToken(token);
            if (authIsLockedSessionRow(lockedRow)) {
              c.header('cache-control', 'no-store');
              return c.json({ ...authLockedSessionBody(lockedRow), error: 'session is locked; re-authenticate with Google' }, 423);
            }
            const status = Number.isInteger(error?.status) ? error.status : 401;
            if (status === 401) clearAuthCookie(c, AUTH_SESSION_COOKIE, '/', 'Strict');
            sessionFailure = {
              status,
              code: error?.code ?? 'session/invalid',
              message: status === 401 ? 'not signed in' : (error?.message ?? 'authentication failed'),
            };
          }
          if (!context && !sessionFailure) {
            sessionFailure = { status: 401, code: 'auth/not-signed-in', message: 'not signed in' };
          }
        }
        if (context) {
          c.set('authContext', context);
          c.set('principal', context.principal);
          c.set('authSession', context.session);
          const denied = await authGateAuthorizeRequest(c, context);
          if (denied) return denied;
        } else {
          // V6.5 §6: a provider's top-level redirect back to the loopback
          // callback does not carry the SameSite=Strict session cookie. Admit
          // that one GET route only with a valid attempt-bound binding cookie:
          // the state must resolve to a live index entry and sha256(cookie)
          // must match the hash stored at begin. The callback handler/lifecycle
          // still verify state, provider, window, active user, identity and
          // scopes exactly as before. A resolved-but-locked session (423), a
          // non-owner session (403) and other session failures never fall back
          // to the binding cookie.
          const boundAttempt = sessionFailure && sessionFailure.status === 401
            ? pluginConnectionCallbackBindingAdmission(c)
            : null;
          if (!boundAttempt) {
            return authGateDeny(c, sessionFailure.status, sessionFailure.code, sessionFailure.message);
          }
          c.set('pluginConnectionBindingAttempt', boundAttempt);
        }
      }
    }
    await next();
    c.header('x-content-type-options', 'nosniff');
    c.header('x-frame-options', 'SAMEORIGIN');
    c.header('referrer-policy', 'no-referrer');
    c.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  });

  // V4: the calm Claude-inspired conversation workspace is the primary product.
  // The original dashboard remains reachable at /classic for compatibility.
  app.get('/', (c) => c.html(renderV3Shell({ brand })));
  app.get('/classic', (c) => c.html(renderShell({ brand, bootstrap })));

  app.get('/api/v1/brand', (c) => c.json(brand));

  // Single source for the health identity used by both the route and the
  // read-only diagnostics collector. /api/v1/health's additive dataProfile is
  // the loopback profile identity for Diagnose Shall (no secrets/content).
  const runtimeHealthIdentity = () => ({
    status: 'ok',
    app: brand.appName,
    version: '0.1.0',
    dataProfile: { id: basename(runtimeDataDir), dataDir: runtimeDataDir },
  });

  app.get('/api/v1/health', (c) => c.json({
    ...runtimeHealthIdentity(),
    time: new Date().toISOString(),
  }));

  app.get('/api/v1/readiness', (c) => {
    return c.json(readDatabaseReadiness());
  });

  // --- V6.4 §4/§5 auth routes (Google OIDC → first-party revocable session) ----
  // Every identity fact is derived from a verified ID token plus DB rows; no
  // request-supplied owner/role header is consulted (global rejection above).
  // Limit: these routes issue and revoke sessions but do NOT yet re-gate the
  // legacy bootstrap-owner data routes (full per-resource isolation is pending).
  app.get('/api/v1/auth/status', (c) => {
    authNoStore(c);
    let signedIn = false;
    let locked = false;
    const token = getCookie(c, AUTH_SESSION_COOKIE);
    if (token) {
      try { accountMigration.resolveSession(token); signedIn = true; }
      catch {
        signedIn = false;
        // A server-confirmed lock (revocation reason 'locked') is reported so a
        // client can tell "locked, re-auth required" from an ordinary sign-out.
        locked = authIsLockedSessionRow(authSessionRowByToken(token));
      }
    }
    return locked
      ? c.json({ configured: authConfigured, testMode: authTestMode, signedIn, locked: true, reauthRequired: true })
      : c.json({ configured: authConfigured, testMode: authTestMode, signedIn });
  });

  app.post('/api/v1/auth/google/start', async (c) => {
    authNoStore(c);
    if (!authConfigured) return c.json({ error: 'Google sign-in is not configured', code: 'auth/not-configured' }, 503);
    const rawBody = await c.req.text();
    let body = {};
    if (rawBody.trim()) {
      try { body = JSON.parse(rawBody); } catch { return c.json({ error: 'request body must be valid JSON', code: 'auth/invalid-request' }, 400); }
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'request body must be a JSON object', code: 'auth/invalid-request' }, 400);
    }
    const returnTo = typeof body.returnTo === 'string' ? body.returnTo : undefined;
    // V6.4 lock/re-auth: `intent:'reauth'` (or the forward-compatible reauth:true
    // hint sent by the w47 account UI) starts a bounded, server-recorded
    // re-authentication attempt. Any other intent value keeps the ordinary
    // sign-in behavior (the field is ignored, as before).
    const intent = typeof body.intent === 'string' ? body.intent.trim().toLowerCase() : '';
    // V6.4 A04: `intent:'owner_link'` starts a Google verification for the
    // explicit legacy-owner migration flow. The callback then yields a
    // short-lived verified-identity ticket, NEVER a session.
    const wantsOwnerLink = intent === 'owner_link' || intent === 'link_owner';
    const wantsReauth = !wantsOwnerLink && (intent === 'reauth' || body.reauth === true);
    // Choosing another account (switch_account / add_account) must also ask
    // Google for an explicit account choice; otherwise a still-valid browser
    // session silently reuses the old account. The client already sends
    // prompt:'select_account' for both intents — forward it like re-auth does.
    const wantsAccountChoice = !wantsOwnerLink && (intent === 'switch_account' || intent === 'add_account');
    const binding = randomBytes(32).toString('base64url');
    try {
      const nowMs = authNowMs();
      let reauthAccountId = null;
      let reauthLockedSessionId = null;
      let reauthReplaceSessionId = null;
      if (wantsReauth) {
        // Bind a re-auth attempt to the account this browser is proving: the
        // locked session the lock endpoint revoked, or a currently valid
        // session that will be replaced after a fresh Google verification.
        const sessionRow = authSessionRowByToken(getCookie(c, AUTH_SESSION_COOKIE));
        if (authIsLockedSessionRow(sessionRow)) {
          reauthAccountId = sessionRow.account_id;
          reauthLockedSessionId = sessionRow.id;
        } else if (sessionRow && !sessionRow.revoked_at
          && nowMs < Date.parse(sessionRow.absolute_expires_at) && nowMs < Date.parse(sessionRow.idle_expires_at)) {
          reauthAccountId = sessionRow.account_id;
          reauthReplaceSessionId = sessionRow.id;
        }
      }
      authAttempts.expireDue(nowMs);
      authAttempts.prune({ now: nowMs });
      pruneAuthReauthContexts(nowMs);
      authMigrationPrune(nowMs);
      const started = authAttempts.beginGoogleAuthorization({
        clientId: authClientId, redirectUri: authRedirectUri, returnTo,
        channel: AUTH_CHANNELS.WEB, binding, now: nowMs,
        authorizationEndpoint: authEndpoints.authorizationEndpoint,
        // Re-auth (and explicit account switching / adding) asks Google for
        // an explicit account choice. The identity core's prompt allowlist is
        // consent/select_account/none (no 'login'), so freshness is enforced
        // on the callback by a max ID-token age.
        ...(wantsReauth || wantsAccountChoice ? { prompt: 'select_account' } : {}),
      });
      if (wantsReauth) {
        let state = null;
        try { state = new URL(started.url).searchParams.get('state'); } catch { state = null; }
        if (state) {
          authReauthContexts.set(state, {
            accountId: reauthAccountId,
            lockedSessionId: reauthLockedSessionId,
            replaceSessionId: reauthReplaceSessionId,
            expiresAt: started.expiresAt,
          });
        }
      }
      if (wantsOwnerLink) {
        let state = null;
        try { state = new URL(started.url).searchParams.get('state'); } catch { state = null; }
        if (state) authMigrationContexts.set(state, { expiresAt: started.expiresAt });
      }
      setCookie(c, AUTH_BINDING_COOKIE, binding, {
        path: '/api/v1/auth', httpOnly: true, sameSite: 'Lax', secure: authCookieSecure,
        maxAge: Math.max(1, Math.floor((started.expiresAt - nowMs) / 1000)),
      });
      return c.json({
        authorizationUrl: started.url, expiresAt: new Date(started.expiresAt).toISOString(),
        ...(wantsReauth ? { intent: 'reauth' } : {}),
        ...(wantsOwnerLink ? { intent: 'owner_link' } : {}),
      });
    } catch (error) {
      if (!(error instanceof AuthIdentityError)) throw error;
      return c.json({ error: error.message, code: error.code }, error.code === 'too_many_pending_attempts' ? 429 : 400);
    }
  });

  app.get('/api/v1/auth/google/callback', async (c) => {
    authNoStore(c);
    if (!authConfigured) return c.json({ error: 'Google sign-in is not configured', code: 'auth/not-configured' }, 503);
    const binding = getCookie(c, AUTH_BINDING_COOKIE);
    let callbackState = null;
    try { callbackState = new URL(c.req.url).searchParams.get('state'); } catch { callbackState = null; }
    const reauthContext = callbackState ? (authReauthContexts.get(callbackState) ?? null) : null;
    const migrationContext = callbackState ? (authMigrationContexts.get(callbackState) ?? null) : null;
    let grant;
    try {
      grant = authAttempts.handleCallback({ callbackUrl: c.req.url, binding, channel: AUTH_CHANNELS.WEB, now: authNowMs() });
    } catch (error) {
      if (!(error instanceof AuthIdentityError)) throw error;
      if (['authorization_denied', 'attempt_expired', 'attempt_cancelled', 'attempt_replayed'].includes(error.code)) {
        clearAuthCookie(c, AUTH_BINDING_COOKIE, '/api/v1/auth', 'Lax');
        if (callbackState) { authReauthContexts.delete(callbackState); authMigrationContexts.delete(callbackState); }
      }
      return c.json({ error: 'Google sign-in could not be completed', code: error.code }, AUTH_CALLBACK_ERROR_STATUS[error.code] ?? 400);
    }
    // The one-time attempt is consumed from this point on; the browser-binding
    // cookie has served its purpose and is cleared for every downstream outcome.
    clearAuthCookie(c, AUTH_BINDING_COOKIE, '/api/v1/auth', 'Lax');
    if (callbackState) { authReauthContexts.delete(callbackState); authMigrationContexts.delete(callbackState); }
    let exchangeResult = null;
    try {
      exchangeResult = await authExchangeResolved({
        code: grant.code, codeVerifier: grant.codeVerifier, redirectUri: grant.redirectUri,
        clientId: authClientId, clientSecret: authClientSecret, tokenEndpoint: authEndpoints.tokenEndpoint,
      });
    } catch { exchangeResult = null; }
    const idToken = exchangeResult && typeof exchangeResult === 'object' ? (exchangeResult.idToken ?? exchangeResult.id_token) : null;
    if (typeof idToken !== 'string' || idToken.length === 0) {
      return c.json({ error: 'Google sign-in could not be completed', code: 'auth/token-exchange-failed' }, 502);
    }
    let verified;
    try {
      verified = await verifyGoogleIdToken({
        idToken, clientId: authClientId, nonce: grant.nonce,
        verifySignature: authVerifyResolved, now: authNowMs(),
        // A re-auth attempt demands a freshly minted Google ID token (iat no
        // older than 5 minutes) in addition to the normal full claim checks.
        ...(reauthContext ? { maxTokenAgeMs: AUTH_REAUTH_TOKEN_MAX_AGE_MS } : {}),
      });
    } catch (error) {
      if (!(error instanceof AuthIdentityError)) throw error;
      return c.json({ error: 'Google sign-in could not be completed', code: error.code }, 401);
    }
    // V6.4 A04: an owner-link attempt hands the browser a short-lived ticket
    // proving THIS callback verified these exact Google claims. It is not a
    // session: no shall_web_session cookie is set here and no account lookup
    // or write happens. The explicit link route still requires a valid
    // one-time local-owner proof + confirm + same-origin.
    if (migrationContext) {
      const issuedMs = authNowMs();
      authMigrationPrune(issuedMs);
      const ticketId = randomBytes(24).toString('base64url');
      authMigrationTickets.set(ticketId, {
        issuer: verified.issuer, subject: verified.subject,
        verifiedAt: new Date(issuedMs).toISOString(),
        expiresAt: issuedMs + AUTH_MIGRATION_TICKET_TTL_MS,
      });
      setCookie(c, AUTH_MIGRATION_TICKET_COOKIE, ticketId, {
        path: '/api/v1/auth', httpOnly: true, sameSite: 'Strict', secure: authCookieSecure,
        maxAge: Math.floor(AUTH_MIGRATION_TICKET_TTL_MS / 1000),
      });
      return c.redirect(`${grant.returnTo}?accountMigration=verified`, 302);
    }
    // Link only through an ALREADY-verified identity row. Email/name/avatar are
    // never identity inputs, and an unknown identity never creates a user,
    // account, membership or admin role (no first-user-admin path).
    const linkedIdentity = db.prepare(`SELECT * FROM shall_account_identities
      WHERE subject = ? AND issuer IN (?, ?) AND verified_at IS NOT NULL AND length(trim(verified_at)) > 0
      ORDER BY created_at ASC LIMIT 1`).get(verified.subject, AUTH_GOOGLE_ISSUERS[0], AUTH_GOOGLE_ISSUERS[1]);
    if (!linkedIdentity) {
      return c.json({ error: 'This Google identity is not linked to an account. Link it through the explicit owner migration or invite flow first.', code: 'auth/identity-not-linked' }, 403);
    }
    // A re-auth started from a locked / signed-in session must complete with
    // that same account; switching accounts requires a fresh sign-in without
    // a reauth intent (or an explicit sign-out first).
    if (reauthContext && reauthContext.accountId && reauthContext.accountId !== linkedIdentity.account_id) {
      return c.json({ error: 'Re-authentication must be completed with the same Google account', code: 'auth/reauth-account-mismatch' }, 403);
    }
    let created;
    try {
      created = accountMigration.createSession({ accountId: linkedIdentity.account_id });
      // Step-up re-auth (a valid session was already present) rotates the
      // session: the fresh row is issued and the old row is revoked. Lock
      // re-auth (the old row is already revoked with reason 'locked') only
      // mints the new session; the locked row stays revoked forever.
      if (reauthContext && reauthContext.replaceSessionId && reauthContext.replaceSessionId !== created.sessionId) {
        try { accountMigration.revokeSession({ sessionId: reauthContext.replaceSessionId, reason: 'reauth-replaced' }); }
        catch (error) { if (!(error instanceof AccountMigrationError)) throw error; }
      }
    } catch (error) {
      if (!(error instanceof AccountMigrationError)) throw error;
      return c.json({ error: 'Google sign-in could not be completed', code: error.code }, error.status ?? 403);
    }
    setCookie(c, AUTH_SESSION_COOKIE, created.token, {
      path: '/', httpOnly: true, sameSite: 'Strict', secure: authCookieSecure,
      maxAge: Math.max(1, Math.floor((Date.parse(created.absoluteExpiresAt) - authNowMs()) / 1000)),
    });
    // A fresh Google sign-in supersedes any in-flight migration ticket.
    clearAuthCookie(c, AUTH_MIGRATION_TICKET_COOKIE, '/api/v1/auth', 'Strict');
    return c.redirect(grant.returnTo, 302);
  });

  app.post('/api/v1/auth/logout', async (c) => {
    authNoStore(c);
    const parsedBody = await readAuthJsonObject(c);
    if (!parsedBody.ok) return c.json({ error: 'request body must be a JSON object', code: 'auth/invalid-request' }, 400);
    // V6.4 lifecycle: `scope:'all'` (or `everywhere:true`) signs out every
    // active session of this account through AccountMigrationService; the
    // default stays "this session only".
    const everywhere = parsedBody.body.scope === 'all' || parsedBody.body.everywhere === true;
    const token = getCookie(c, AUTH_SESSION_COOKIE);
    if (everywhere) {
      let accountId = null;
      if (token) {
        try { accountId = accountMigration.resolveSession(token).principal.accountId; }
        catch (error) {
          if (!(error instanceof AccountMigrationError)) throw error;
          // A locked session can still ask to end every other session of its
          // account; its durable lock marker names the account.
          const row = authSessionRowByToken(token);
          if (authIsLockedSessionRow(row)) accountId = row.account_id;
        }
      }
      if (accountId) {
        const revoked = accountMigration.revokeAllSessions({ accountId, reason: 'logout-all' });
        clearAuthCookie(c, AUTH_SESSION_COOKIE, '/', 'Strict');
        return c.json({
          ok: true, signedIn: false, scope: 'all', everywhere: true, revokedAll: true,
          revokedCount: Number(revoked.revoked) || 0,
        });
      }
      // Without an identifiable account we must not claim "everywhere".
      clearAuthCookie(c, AUTH_SESSION_COOKIE, '/', 'Strict');
      return c.json({ ok: true, signedIn: false });
    }
    if (token) {
      try { accountMigration.revokeSessionByToken({ token, reason: 'logout' }); }
      catch (error) { if (!(error instanceof AccountMigrationError)) throw error; }
    }
    clearAuthCookie(c, AUTH_SESSION_COOKIE, '/', 'Strict');
    return c.json({ ok: true, signedIn: false });
  });

  app.post('/api/v1/auth/lock', async (c) => {
    authNoStore(c);
    const token = getCookie(c, AUTH_SESSION_COOKIE);
    if (!token) return c.json({ error: 'not signed in', code: 'auth/not-signed-in' }, 401);
    const parsedBody = await readAuthJsonObject(c);
    if (!parsedBody.ok) return c.json({ error: 'request body must be a JSON object', code: 'auth/invalid-request' }, 400);
    let resolved;
    try { resolved = accountMigration.resolveSession(token); }
    catch (error) {
      if (!(error instanceof AccountMigrationError)) throw error;
      const row = authSessionRowByToken(token);
      if (authIsLockedSessionRow(row)) return c.json(authLockedSessionBody(row), 401);
      clearAuthCookie(c, AUTH_SESSION_COOKIE, '/', 'Strict');
      return c.json({ error: 'not signed in', code: error.code }, 401);
    }
    let lockedSession;
    try { lockedSession = accountMigration.revokeSession({ sessionId: resolved.session.id, reason: AUTH_LOCKED_REASON }); }
    catch (error) {
      if (!(error instanceof AccountMigrationError)) throw error;
      return c.json({ error: 'session could not be locked', code: error.code }, error.status ?? 500);
    }
    // The cookie is deliberately NOT cleared: the session row carries the
    // durable server-side lock marker (revoked_at + revoked_reason 'locked'),
    // so /me, /status and the session routes refuse it until a fresh Google
    // re-auth issues a NEW session. Reloading cannot restore the old session.
    return c.json({
      ok: true, locked: true, reauthRequired: true, signedIn: false, scope: 'session',
      reason: parsedBody.body.reason === 'inactivity' ? 'inactivity' : 'manual',
      lockedAt: lockedSession.revokedAt,
      reauth: { start: '/api/v1/auth/google/start', intent: 'reauth' },
      session: { idTail: authSessionTail(lockedSession.id) },
    });
  });

  app.get('/api/v1/auth/sessions', (c) => {
    authNoStore(c);
    const token = getCookie(c, AUTH_SESSION_COOKIE);
    if (!token) return c.json({ error: 'not signed in', code: 'auth/not-signed-in' }, 401);
    let resolved;
    try { resolved = accountMigration.resolveSession(token); }
    catch (error) {
      if (!(error instanceof AccountMigrationError)) throw error;
      const row = authSessionRowByToken(token);
      if (authIsLockedSessionRow(row)) return c.json(authLockedSessionBody(row), 401);
      clearAuthCookie(c, AUTH_SESSION_COOKIE, '/', 'Strict');
      return c.json({ error: 'not signed in', code: error.code }, 401);
    }
    const nowIso = new Date(authNowMs()).toISOString();
    const rows = db.prepare(`SELECT id, created_at, last_seen_at, idle_expires_at, absolute_expires_at
      FROM shall_account_sessions
      WHERE account_id = ? AND revoked_at IS NULL AND absolute_expires_at > ? AND idle_expires_at > ?
      ORDER BY created_at DESC, id DESC`).all(resolved.principal.accountId, nowIso, nowIso);
    // Redacted: id tail + times + current flag only. No full id, account id,
    // token, token hash or revocation detail is ever returned here.
    return c.json({ sessions: rows.map((row) => authSessionView(row, resolved.session.id)) });
  });

  app.post('/api/v1/auth/sessions/:id/revoke', (c) => {
    authNoStore(c);
    const token = getCookie(c, AUTH_SESSION_COOKIE);
    if (!token) return c.json({ error: 'not signed in', code: 'auth/not-signed-in' }, 401);
    let resolved;
    try { resolved = accountMigration.resolveSession(token); }
    catch (error) {
      if (!(error instanceof AccountMigrationError)) throw error;
      const row = authSessionRowByToken(token);
      if (authIsLockedSessionRow(row)) return c.json(authLockedSessionBody(row), 401);
      clearAuthCookie(c, AUTH_SESSION_COOKIE, '/', 'Strict');
      return c.json({ error: 'not signed in', code: error.code }, 401);
    }
    const target = String(c.req.param('id') ?? '').trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(target)) {
      return c.json({ error: 'session id is malformed', code: 'session/invalid-id' }, 400);
    }
    // Own-account scope only. The list exposes only the last 8 characters of
    // the id, so revoke accepts that tail or the full id. A foreign account's
    // id is never looked up and is indistinguishable from an unknown id (404).
    const ownRows = db.prepare('SELECT id, revoked_at FROM shall_account_sessions WHERE account_id = ?').all(resolved.principal.accountId);
    const matches = ownRows.filter((row) => row.id === target
      || (target.length >= AUTH_SESSION_TAIL_LENGTH && row.id.endsWith(target)));
    if (matches.length === 0) return c.json({ error: 'session not found', code: 'session/not-found' }, 404);
    if (matches.length > 1) return c.json({ error: 'session id is ambiguous; use more characters', code: 'session/ambiguous-id' }, 409);
    const row = matches[0];
    const isCurrent = row.id === resolved.session.id;
    const alreadyRevoked = Boolean(row.revoked_at);
    if (!alreadyRevoked) {
      try { accountMigration.revokeSession({ sessionId: row.id, reason: isCurrent ? 'logout-session' : 'revoked-by-user' }); }
      catch (error) {
        if (!(error instanceof AccountMigrationError)) throw error;
        return c.json({ error: 'session could not be revoked', code: error.code }, error.status ?? 500);
      }
    }
    if (isCurrent) clearAuthCookie(c, AUTH_SESSION_COOKIE, '/', 'Strict');
    return c.json({
      ok: true, revoked: true, alreadyRevoked, current: isCurrent, cleared: isCurrent,
      signedIn: !isCurrent, scope: 'session',
      session: { id: authSessionTail(row.id), idTail: authSessionTail(row.id), current: isCurrent },
    });
  });

  app.get('/api/v1/auth/me', (c) => {
    authNoStore(c);
    const token = getCookie(c, AUTH_SESSION_COOKIE);
    if (!token) return c.json({ error: 'not signed in', code: 'auth/not-signed-in' }, 401);
    try {
      const { principal, session } = accountMigration.resolveSession(token);
      const identityRow = db.prepare('SELECT issuer, subject, verified_at FROM shall_account_identities WHERE account_id = ? ORDER BY created_at ASC LIMIT 1').get(principal.accountId) ?? null;
      return c.json({
        signedIn: true,
        // Additive capability hint for the UI: whether this session is the
        // DB instance-owner account (the documented owner-legacy fallthrough).
        // It is derived from the resolved session, never from the request, and
        // is NOT an authorization grant — w58/w67 checks still run per route.
        isInstanceOwner: authIsInstanceOwner({ principal }),
        principal,
        session: {
          id: session.id, createdAt: session.createdAt, lastSeenAt: session.lastSeenAt,
          idleExpiresAt: session.idleExpiresAt, absoluteExpiresAt: session.absoluteExpiresAt,
        },
        identity: identityRow ? { provider: 'google', issuer: identityRow.issuer, subject: identityRow.subject, verifiedAt: identityRow.verified_at } : null,
      });
    } catch (error) {
      if (!(error instanceof AccountMigrationError)) throw error;
      // A server-side lock is reported explicitly (401 + session/locked with
      // locked/reauthRequired flags). The cookie is kept for this state so
      // /status can still report locked:true; it is a dead, revoked token and
      // cannot resolve. Ordinary invalid/expired sessions clear it as before.
      const row = authSessionRowByToken(token);
      if (authIsLockedSessionRow(row)) return c.json(authLockedSessionBody(row), 401);
      clearAuthCookie(c, AUTH_SESSION_COOKIE, '/', 'Strict');
      return c.json({ error: 'not signed in', code: error.code }, 401);
    }
  });

  // --- V6.4 A04: explicit legacy owner → verified Google identity migration ---
  // Flow (never a Google sign-in and never a session):
  //   1. POST /api/v1/auth/google/start {intent:'owner_link'} → existing OAuth
  //      verification; the callback issues ONLY a short-lived verified-identity
  //      ticket cookie (no session cookie, no account lookup or write).
  //   2. POST /api/v1/auth/migration/preview  dry run, zero writes.
  //   3. POST /api/v1/auth/migration/owner-proof  one-time local-owner proof.
  //   4. POST /api/v1/auth/migration/link  confirm + same-origin + proof + ticket.
  //   5. The caller must then complete a normal Google sign-in for a session.
  // GET /api/v1/auth/migration/status and POST .../rollback are for a signed-in
  // instance-owner session (rollback revokes the account's sessions).
  const authMigrationError = (c, error) => {
    if (!(error instanceof AccountMigrationError)) throw error;
    const details = error.details && typeof error.details === 'object' ? error.details : {};
    const extra = {};
    for (const key of ['claimId', 'status', 'field', 'max']) {
      if (details[key] !== undefined && details[key] !== null) extra[key] = details[key];
    }
    return c.json({ error: error.message, code: error.code, ...extra }, Number.isInteger(error.status) ? error.status : 400);
  };
  const authMigrationJsonObject = async (c) => {
    const contentType = String(c.req.header('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
      return { error: c.json({ error: 'the migration API accepts application/json only', code: 'migration/json-required' }, 415) };
    }
    const raw = await c.req.text();
    if (raw.length > 131072) {
      return { error: c.json({ error: 'request body is too large', code: 'migration/body-too-large' }, 413) };
    }
    if (!raw.trim()) return { body: {} };
    let parsed;
    try { parsed = JSON.parse(raw); } catch {
      return { error: c.json({ error: 'request body must be a JSON object', code: 'migration/invalid-request' }, 400) };
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { error: c.json({ error: 'request body must be a JSON object', code: 'migration/invalid-request' }, 400) };
    }
    return { body: parsed };
  };
  // CSRF fence for the state-changing migration calls: a real same-origin
  // browser Origin header matching this Host is REQUIRED (unlike the general
  // origin check, missing Origin is refused), the body must be application/json
  // and Sec-Fetch-Site, when present, must be same-origin/none.
  const authMigrationSameOrigin = (c) => {
    const origin = c.req.header('origin');
    const host = String(c.req.header('host') ?? '').trim().toLowerCase();
    if (!origin || !host) return false;
    let parsed;
    try { parsed = new URL(origin); } catch { return false; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.host.toLowerCase() !== host) return false;
    const fetchSite = String(c.req.header('sec-fetch-site') ?? '').trim().toLowerCase();
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
    return true;
  };
  // The browser ticket id is only a lookup key for the server-side verified
  // claims; expired/missing tickets behave exactly like "no verified identity".
  const authMigrationTicketForRequest = (c) => {
    const ticketId = getCookie(c, AUTH_MIGRATION_TICKET_COOKIE);
    if (!ticketId) return null;
    const nowMs = authNowMs();
    authMigrationPrune(nowMs);
    const ticket = authMigrationTickets.get(ticketId);
    if (!ticket) return null;
    return { ticketId, issuer: ticket.issuer, subject: ticket.subject, verifiedAt: ticket.verifiedAt, expiresAt: ticket.expiresAt };
  };
  const authMigrationResolveOwnerRequest = (c) => {
    const token = getCookie(c, AUTH_SESSION_COOKIE);
    if (!token) return { error: { status: 401, body: { error: 'not signed in', code: 'auth/not-signed-in' } } };
    let resolved;
    try { resolved = accountMigration.resolveSession(token); }
    catch (error) {
      if (!(error instanceof AccountMigrationError)) throw error;
      const row = authSessionRowByToken(token);
      if (authIsLockedSessionRow(row)) return { error: { status: 401, body: authLockedSessionBody(row) } };
      clearAuthCookie(c, AUTH_SESSION_COOKIE, '/', 'Strict');
      return { error: { status: 401, body: { error: 'not signed in', code: error.code } } };
    }
    if (!authIsInstanceOwner(resolved)) {
      return { error: { status: 403, body: { error: 'only the local owner account can use legacy owner migration', code: 'migration/owner-required' } } };
    }
    return { resolved, token };
  };

  app.get('/api/v1/auth/migration/status', (c) => {
    authNoStore(c);
    const owner = authMigrationResolveOwnerRequest(c);
    if (owner.error) return c.json(owner.error.body, owner.error.status);
    try {
      const recovery = accountMigration.recoveryReport({ ownerUserId: bootstrap.owner.id });
      return c.json({
        signedIn: true, isInstanceOwner: true,
        accountId: recovery.accountId, accountStatus: recovery.accountStatus,
        accountExists: recovery.accountExists, configured: authConfigured,
        linked: recovery.identities.length > 0,
        identities: recovery.identities.map((identity) => ({
          issuer: identity.issuer, subject: identity.subject, verifiedAt: identity.verifiedAt, createdAt: identity.createdAt,
        })),
        pendingClaims: recovery.pendingClaims,
        claims: recovery.claims.map((claim) => ({
          id: claim.id, status: claim.status, issuer: claim.issuer, subject: claim.subject,
          idempotencyKey: claim.idempotencyKey, createdAt: claim.createdAt, updatedAt: claim.updatedAt,
          linkedAt: claim.linkedAt, rolledBackAt: claim.rolledBackAt, rollbackReason: claim.rollbackReason,
        })),
        rollbackAvailable: recovery.claims.some((claim) => claim.status === 'linked'),
        inventory: { counts: recovery.inventory.counts, total: recovery.inventory.total, fingerprint: recovery.inventory.fingerprint },
        audit: recovery.auditEvents.map((event) => ({ at: event.at, event: event.event, claimId: event.claimId })),
        generatedAt: recovery.generatedAt,
      });
    } catch (error) { return authMigrationError(c, error); }
  });

  app.post('/api/v1/auth/migration/preview', async (c) => {
    authNoStore(c);
    const parsed = await authMigrationJsonObject(c);
    if (parsed.error) return parsed.error;
    if (!authConfigured) {
      return c.json({ error: 'Google sign-in is not configured on this runtime', code: 'auth/not-configured', dryRun: true, writes: false }, 503);
    }
    const ownerUserId = bootstrap.owner.id;
    const rawKey = parsed.body.idempotencyKey;
    let idempotencyKey = null;
    if (rawKey !== undefined && rawKey !== null) {
      if (typeof rawKey !== 'string' || !rawKey.trim() || rawKey.trim().length > 200) {
        return c.json({ error: 'idempotencyKey must be a non-empty string of at most 200 characters', code: 'migration/invalid-input', field: 'idempotencyKey', dryRun: true, writes: false }, 400);
      }
      idempotencyKey = rawKey.trim();
    }
    let inventory;
    try { inventory = accountMigration.inventoryLegacyOwner({ ownerUserId }); }
    catch (error) { return authMigrationError(c, error); }
    const warnings = [];
    const idempotency = { provided: Boolean(idempotencyKey), outcome: idempotencyKey ? 'unknown' : 'not-checked', claimId: null, status: null };
    const ticket = authMigrationTicketForRequest(c);
    if (!ticket) {
      warnings.push({ code: 'identity/verification-required', message: 'Verify your Google identity first: the preview cannot link and never writes, and a link needs a verified Google identity.' });
      return c.json({
        dryRun: true, writes: false, step: 'verify-google', status: 'needs-verification',
        eligible: false, alreadyLinked: false, collision: false, blockers: [], warnings,
        verifiedIdentity: null, identity: null, accountExists: inventory.accountExists,
        inventory: { counts: inventory.counts, groups: inventory.groups, total: inventory.total, fingerprint: inventory.fingerprint, generatedAt: inventory.generatedAt },
        idempotency, activeClaimId: null,
        requirements: ['local-owner-proof-token', 'verified-identity-confirmation'],
        generatedAt: new Date(authNowMs()).toISOString(),
      });
    }
    let report;
    try { report = accountMigration.reportAssociation({ ownerUserId, issuer: ticket.issuer, subject: ticket.subject }); }
    catch (error) { return authMigrationError(c, error); }
    for (const blocker of report.blockers) warnings.push({ code: blocker.code, message: blocker.message });
    if (report.alreadyLinked) warnings.push({ code: 'identity/already-linked', message: 'this Google identity is already linked to the local owner account; no change is needed' });
    if (report.collision) warnings.push({ code: 'identity/collision', message: 'this Google identity is already linked to a different account; nothing can be linked to it' });
    if (!report.accountExists) warnings.push({ code: 'account/will-be-created', message: 'the normalized owner account and its memberships are created only when a confirmed link runs' });
    const activeClaim = report.activeClaimId
      ? db.prepare('SELECT id, status FROM shall_account_migration_claims WHERE id = ?').get(report.activeClaimId)
      : null;
    if (activeClaim && activeClaim.status === 'pending') {
      warnings.push({ code: 'migration/claim-pending', message: `a pending migration claim (${activeClaim.id}) exists; a confirmed link resumes it` });
    }
    if (idempotencyKey) {
      const byKey = db.prepare('SELECT id, legacy_user_id, issuer, subject, status FROM shall_account_migration_claims WHERE idempotency_key = ?').get(idempotencyKey);
      if (byKey) {
        idempotency.claimId = byKey.id; idempotency.status = byKey.status;
        if (byKey.legacy_user_id !== ownerUserId || byKey.issuer !== ticket.issuer || byKey.subject !== ticket.subject) {
          idempotency.outcome = 'conflict';
          warnings.push({ code: 'claim/idempotency-conflict', message: 'this idempotency key was already used for a different link; choose a new key' });
        } else if (byKey.status === 'pending') idempotency.outcome = 'resume';
        else if (byKey.status === 'linked') idempotency.outcome = 'already-linked';
        else idempotency.outcome = 'not-resumable';
      } else if (report.activeClaimId) {
        idempotency.outcome = 'resume'; idempotency.claimId = report.activeClaimId; idempotency.status = activeClaim?.status ?? null;
      } else idempotency.outcome = 'new';
    }
    return c.json({
      dryRun: true, writes: false,
      step: report.status === 'blocked' ? 'blocked' : report.alreadyLinked ? 'already-linked' : 'ready',
      status: report.status, eligible: report.eligible, alreadyLinked: report.alreadyLinked, collision: report.collision,
      blockers: report.blockers.map((blocker) => ({ code: blocker.code, message: blocker.message })),
      warnings,
      verifiedIdentity: { issuer: ticket.issuer, subject: ticket.subject, verifiedAt: ticket.verifiedAt, method: 'google-id-token' },
      identity: { issuer: ticket.issuer, subject: ticket.subject },
      accountExists: report.accountExists,
      inventory: { counts: report.inventory.counts, groups: report.inventory.groups, total: report.inventory.total, fingerprint: report.inventory.fingerprint, generatedAt: report.inventory.generatedAt },
      idempotency, activeClaimId: report.activeClaimId,
      requirements: report.requirements,
      generatedAt: report.generatedAt,
    });
  });

  app.post('/api/v1/auth/migration/owner-proof', async (c) => {
    authNoStore(c);
    if (!authConfigured) return c.json({ error: 'Google sign-in is not configured on this runtime', code: 'auth/not-configured' }, 503);
    if (!authMigrationSameOrigin(c)) return c.json({ error: 'a same-origin request is required', code: 'migration/origin-required' }, 403);
    const parsed = await authMigrationJsonObject(c);
    if (parsed.error) return parsed.error;
    const ticket = authMigrationTicketForRequest(c);
    if (!ticket) return c.json({ error: 'verify a Google identity before requesting a local owner proof', code: 'identity/verification-required' }, 409);
    try {
      const proof = accountMigration.issueOwnerProof({ ownerUserId: bootstrap.owner.id });
      // Returned ONCE to this caller; only its SHA-256 hash is persisted.
      return c.json({
        proof: { token: proof.token, proofId: proof.proofId, issuedAt: proof.issuedAt, expiresAt: proof.expiresAt, ttlMs: proof.ttlMs },
        verifiedIdentity: { issuer: ticket.issuer, subject: ticket.subject },
      }, 201);
    } catch (error) { return authMigrationError(c, error); }
  });

  app.post('/api/v1/auth/migration/link', async (c) => {
    authNoStore(c);
    if (!authConfigured) return c.json({ error: 'Google sign-in is not configured on this runtime', code: 'auth/not-configured' }, 503);
    if (!authMigrationSameOrigin(c)) return c.json({ error: 'a same-origin request is required', code: 'migration/origin-required' }, 403);
    const parsed = await authMigrationJsonObject(c);
    if (parsed.error) return parsed.error;
    const body = parsed.body;
    if (body.confirm !== true) {
      return c.json({ error: 'explicit confirmation is required to link a Google identity', code: 'migration/confirm-required', field: 'confirm' }, 400);
    }
    const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
    if (!idempotencyKey || idempotencyKey.length > 200) {
      return c.json({ error: 'idempotencyKey is required (1-200 characters)', code: 'migration/invalid-input', field: 'idempotencyKey' }, 400);
    }
    const proofToken = typeof body.ownerProofToken === 'string' ? body.ownerProofToken.trim() : '';
    if (!proofToken) return c.json({ error: 'a local owner proof token is required', code: 'migration/proof-required', field: 'ownerProofToken' }, 400);
    const ticket = authMigrationTicketForRequest(c);
    if (!ticket) {
      return c.json({ error: 'a verified Google identity is required: verify with Google before linking', code: 'identity/verification-required' }, 409);
    }
    try {
      const result = await accountMigration.linkLegacyOwner({
        ownerUserId: bootstrap.owner.id,
        issuer: ticket.issuer, subject: ticket.subject,
        idempotencyKey, proofToken,
        // The service's injected verifier validates this ticket server-side
        // against the claim (exact issuer/subject, expiry).
        confirmation: { type: 'google-id-token', ticketId: ticket.ticketId },
      });
      // NEVER a session from a migration proof: the caller still has to sign
      // in with Google (the new identity row now lets the OAuth callback do so).
      return c.json({
        linked: result.linked === true,
        idempotent: result.idempotent === true,
        identityCreated: result.identityCreated === true,
        claimPrepared: result.claimPrepared === true,
        claimResumed: result.claimResumed === true,
        claimId: result.claimId,
        claim: {
          id: result.claim.id, status: result.claim.status, issuer: result.claim.issuer, subject: result.claim.subject,
          createdAt: result.claim.createdAt, linkedAt: result.claim.linkedAt, rolledBackAt: result.claim.rolledBackAt,
        },
        identity: result.identity ? { issuer: result.identity.issuer, subject: result.identity.subject, verifiedAt: result.identity.verifiedAt } : null,
        inventory: result.inventory,
        signedIn: false,
        next: { action: 'sign-in', start: '/api/v1/auth/google/start' },
      });
    } catch (error) { return authMigrationError(c, error); }
  });

  app.post('/api/v1/auth/migration/rollback', async (c) => {
    authNoStore(c);
    const owner = authMigrationResolveOwnerRequest(c);
    if (owner.error) return c.json(owner.error.body, owner.error.status);
    if (!authMigrationSameOrigin(c)) return c.json({ error: 'a same-origin request is required', code: 'migration/origin-required' }, 403);
    const parsed = await authMigrationJsonObject(c);
    if (parsed.error) return parsed.error;
    const body = parsed.body;
    if (body.confirm !== true) {
      return c.json({ error: 'explicit confirmation is required to roll back a link', code: 'migration/confirm-required', field: 'confirm' }, 400);
    }
    const claimId = typeof body.claimId === 'string' ? body.claimId.trim() : '';
    if (!claimId || claimId.length > 200) return c.json({ error: 'claimId is required', code: 'migration/invalid-input', field: 'claimId' }, 400);
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!reason || reason.length > 500) return c.json({ error: 'a rollback reason is required (1-500 characters)', code: 'migration/invalid-input', field: 'reason' }, 400);
    let claim;
    try { claim = accountMigration.getClaim(claimId); }
    catch (error) { return authMigrationError(c, error); }
    if (claim.accountId !== owner.resolved.principal.accountId) {
      return c.json({ error: 'migration claim not found', code: 'claim/not-found' }, 404);
    }
    try {
      const result = accountMigration.rollbackLink({ claimId, actorUserId: owner.resolved.principal.userId, reason });
      // rollbackLink revoked every session for the account (this one included).
      clearAuthCookie(c, AUTH_SESSION_COOKIE, '/', 'Strict');
      return c.json({
        rolledBack: true, claimId, status: 'rolled_back', signedIn: false,
        removedIdentityId: result.removedIdentityId, removedIdentity: result.removedIdentity,
        sessionsRevoked: result.sessionsRevoked,
      });
    } catch (error) { return authMigrationError(c, error); }
  });

  // --- V6.4 §11 / O04 scoped emergency controls — HTTP surface -----------------
  // Thin owner-scoped layer over EmergencyControlService (w63). The service
  // re-authorizes the DB-derived principal for every stop/scope on every call;
  // these handlers only parse/normalize input and map error statuses.
  //
  // With auth configured the w67 route gate has already required a live session
  // (401 signed-out / 423 locked) and set `authContext`. With auth unconfigured
  // the single-owner local contract is kept: a short-lived, never-exposed
  // first-party session for the bootstrap owner is minted for the request so
  // the unchanged w58 authz core evaluates the same owner rules as a sign-in,
  // then revoked in `finally`. This is the only way to get a writable,
  // DB-derived context without weakening per-scope/tenant authorization.
  const emergencyRoute = (handler) => async (c) => {
    c.header('cache-control', 'no-store');
    let legacySessionId = null;
    try {
      let context = c.get('authContext') ?? null;
      if (!context) {
        if (authRouteGateEnabled) {
          throw new EmergencyControlError('emergency/context-required', 'a DB-derived authorization context is required', 401);
        }
        const minted = accountMigration.createSessionForUser({
          userId: bootstrap.owner.id, idleTtlMs: 300_000, absoluteTtlMs: 300_000,
        });
        legacySessionId = minted.sessionId;
        context = principalAuthz.resolveSession(minted.token);
      }
      return await handler(c, context);
    } catch (error) {
      return emergencyError(c, error);
    } finally {
      if (legacySessionId) {
        try {
          accountMigration.revokeSession({ sessionId: legacySessionId, reason: 'legacy-local-emergency-request' });
        } catch { /* best-effort cleanup; the token was never exposed */ }
      }
    }
  };
  const emergencyError = (c, error) => {
    if (error instanceof EmergencyControlError) {
      const extra = error.details && typeof error.details === 'object' && Object.keys(error.details).length > 0
        ? { details: error.details } : {};
      return authGateDeny(c, Number.isInteger(error.status) ? error.status : 400, error.code, error.message, extra);
    }
    if (error instanceof PrincipalAuthorizationError || error instanceof AccountMigrationError) {
      return authGateDeny(c, Number.isInteger(error.status) ? error.status : 400,
        error.code ?? 'authz/forbidden', error.message ?? 'authorization failed',
        error.details && Object.keys(error.details).length ? { details: error.details } : {});
    }
    throw error;
  };
  const readEmergencyBody = async (c) => {
    const raw = await c.req.text();
    if (!raw.trim()) return {};
    if (raw.length > 131072) {
      throw new EmergencyControlError('emergency/invalid-input', 'request body is too large', 413);
    }
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch { throw new EmergencyControlError('emergency/invalid-input', 'request body must be valid JSON', 400); }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new EmergencyControlError('emergency/invalid-input', 'request body must be a JSON object', 400);
    }
    return parsed;
  };
  const emergencyQueryBool = (raw) => typeof raw === 'string' && ['1', 'true', 'yes'].includes(raw.toLowerCase());
  const emergencyQueryLimit = (raw) => (raw === undefined ? 100 : Number(raw));

  // GET /api/v1/emergency/stops?includeResumed=1&limit=100
  app.get('/api/v1/emergency/stops', emergencyRoute(async (c, context) => {
    const includeResumed = emergencyQueryBool(c.req.query('includeResumed'));
    const limit = emergencyQueryLimit(c.req.query('limit'));
    const stops = emergencyControl.listStops({ context, includeResumed, limit });
    return c.json({ stops, count: stops.length, includeResumed, limit });
  }));

  // POST /api/v1/emergency/stops
  // body: { control, scope?: string | {type,id}, scopeId?, reason?, idempotencyKey?, ack? }
  // `scope` defaults to the control's first allowed scope type. `ack:true`
  // (or `ack:{promptRunIds?, note?}`) records the runtime acknowledgement for
  // the stop's pending in-flight prompt runs after the request is committed —
  // only an execution host that actually observed the cancel should send it.
  // `Idempotency-Key` header is accepted as an alias of idempotencyKey.
  app.post('/api/v1/emergency/stops', emergencyRoute(async (c, context) => {
    const body = await readEmergencyBody(c);
    const control = typeof body.control === 'string' ? body.control.trim() : body.control;

    let scopeType = null;
    let scopeId;
    if (body.scope !== undefined && body.scope !== null) {
      if (typeof body.scope === 'string') {
        scopeType = body.scope;
      } else if (typeof body.scope === 'object' && !Array.isArray(body.scope)) {
        if (body.scope.type !== undefined) scopeType = body.scope.type;
        if (body.scope.id !== undefined && body.scope.id !== null) scopeId = body.scope.id;
      } else {
        throw new EmergencyControlError('emergency/invalid-input',
          'scope must be a scope type string or { type, id }', 400, { field: 'scope' });
      }
    }
    if (body.scopeId !== undefined && body.scopeId !== null && body.scopeId !== '') {
      if (scopeId !== undefined && String(scopeId) !== String(body.scopeId)) {
        throw new EmergencyControlError('emergency/invalid-input',
          'scope.id and scopeId must match', 400, { field: 'scopeId' });
      }
      scopeId = body.scopeId;
    }
    if (scopeType === null || scopeType === '') {
      const allowedScopes = typeof control === 'string' ? EMERGENCY_CONTROL_SCOPES[control] : null;
      scopeType = Array.isArray(allowedScopes) && allowedScopes.length ? allowedScopes[0] : 'account';
    }
    const scope = scopeId === undefined ? { type: scopeType } : { type: scopeType, id: scopeId };

    const headerKey = c.req.header('idempotency-key')
      ?? c.req.header('x-shall-idempotency-key');
    let idempotencyKey = body.idempotencyKey === undefined || body.idempotencyKey === null
      ? undefined : body.idempotencyKey;
    if (typeof headerKey === 'string' && headerKey.trim()) {
      if (idempotencyKey !== undefined && String(idempotencyKey).trim() !== headerKey.trim()) {
        throw new EmergencyControlError('emergency/invalid-input',
          'Idempotency-Key header and idempotencyKey body must match', 400, { field: 'idempotencyKey' });
      }
      if (idempotencyKey === undefined) idempotencyKey = headerKey.trim();
    }

    let ack = null;
    if (body.ack === true) {
      ack = { note: undefined, promptRunIds: null };
    } else if (body.ack !== undefined && body.ack !== null && body.ack !== false) {
      if (typeof body.ack !== 'object' || Array.isArray(body.ack)) {
        throw new EmergencyControlError('emergency/invalid-input',
          'ack must be a boolean or { promptRunIds?, note? }', 400, { field: 'ack' });
      }
      if (body.ack.promptRunIds !== undefined && !Array.isArray(body.ack.promptRunIds)) {
        throw new EmergencyControlError('emergency/invalid-input',
          'ack.promptRunIds must be an array', 400, { field: 'ack.promptRunIds' });
      }
      ack = {
        note: typeof body.ack.note === 'string' ? body.ack.note : undefined,
        promptRunIds: body.ack.promptRunIds ?? null,
      };
    }

    let report = emergencyControl.requestStop({
      context, control, scope, reason: body.reason, idempotencyKey,
    });
    const idempotent = report.idempotent === true;
    if (ack && !idempotent) {
      const wanted = ack.promptRunIds ? new Set(ack.promptRunIds) : null;
      const acknowledged = [];
      for (const pending of report.pending ?? []) {
        if (wanted && !wanted.has(pending.id)) continue;
        report = emergencyControl.acknowledgeStop({
          context, stopId: report.stopId, promptRunId: pending.id,
          note: ack.note ?? 'acknowledged via emergency stop request',
        });
        acknowledged.push(pending.id);
      }
      report = { ...report, acknowledged };
    }
    return c.json(report, idempotent ? 200 : 201);
  }));

  // GET /api/v1/emergency/effects?includeResumed=1&limit=100
  // Aggregated irreversible-effects report over every stop visible to the caller.
  app.get('/api/v1/emergency/effects', emergencyRoute(async (c, context) => {
    const includeResumed = emergencyQueryBool(c.req.query('includeResumed'));
    const limit = emergencyQueryLimit(c.req.query('limit'));
    const stops = emergencyControl.listStops({ context, includeResumed, limit });
    const irreversibleEffects = [];
    const pending = [];
    const checkpointIds = [];
    const effectCounts = {};
    let checkpointsPreserved = 0;
    for (const stop of stops) {
      for (const effect of stop.irreversibleEffects) {
        irreversibleEffects.push({
          stopId: stop.stopId, control: stop.control, scope: stop.scope, ...effect,
        });
      }
      for (const item of stop.pending) pending.push({ stopId: stop.stopId, control: stop.control, ...item });
      checkpointsPreserved += stop.checkpoints.preserved;
      for (const id of stop.checkpoints.ids) checkpointIds.push({ stopId: stop.stopId, id });
      for (const [kind, count] of Object.entries(stop.effectCounts ?? {})) {
        effectCounts[kind] = (effectCounts[kind] ?? 0) + count;
      }
    }
    return c.json({
      generatedAt: new Date(authNowMs()).toISOString(),
      includeResumed,
      stopCount: stops.length,
      effectCounts,
      irreversibleCount: irreversibleEffects.length,
      irreversibleEffects,
      pending,
      checkpoints: { preserved: checkpointsPreserved, ids: checkpointIds },
      stops: stops.map((stop) => ({
        stopId: stop.stopId, control: stop.control, label: stop.label,
        scope: stop.scope, status: stop.status, active: stop.active, resumable: stop.resumable,
        requestedAt: stop.requestedAt, confirmedAt: stop.confirmedAt, resumedAt: stop.resumedAt,
        effectCounts: stop.effectCounts, irreversibleCount: stop.irreversibleEffects.length,
        checkpointsPreserved: stop.checkpoints.preserved, pending: stop.pending.length,
      })),
    });
  }));

  // GET /api/v1/emergency/stops/:id — full stop report (effects included).
  app.get('/api/v1/emergency/stops/:id', emergencyRoute(async (c, context) => {
    return c.json(emergencyControl.getStop({ context, stopId: c.req.param('id') }));
  }));

  // GET /api/v1/emergency/stops/:id/effects — effects for one stop only.
  app.get('/api/v1/emergency/stops/:id/effects', emergencyRoute(async (c, context) => {
    const report = emergencyControl.getStop({ context, stopId: c.req.param('id') });
    return c.json({
      stopId: report.stopId, control: report.control, label: report.label,
      scope: report.scope, status: report.status, active: report.active, resumable: report.resumable,
      effectCounts: report.effectCounts, effects: report.effects,
      irreversibleEffects: report.irreversibleEffects, checkpoints: report.checkpoints,
      pending: report.pending, goalsRequiringResume: report.goalsRequiringResume,
      summary: report.summary,
    });
  }));

  // GET /api/v1/emergency/stops/:id/audit — append-only per-stop event trail.
  app.get('/api/v1/emergency/stops/:id/audit', emergencyRoute(async (c, context) => {
    const stopId = c.req.param('id');
    return c.json({ stopId, events: emergencyControl.getAudit({ context, stopId }) });
  }));

  // POST /api/v1/emergency/stops/:id/reconcile — recompute pending from the DB;
  // confirms when no unacknowledged running target remains.
  app.post('/api/v1/emergency/stops/:id/reconcile', emergencyRoute(async (c, context) => {
    return c.json(emergencyControl.reconcileStop({ context, stopId: c.req.param('id') }));
  }));

  // POST /api/v1/emergency/stops/:id/confirm — reconcile, then 409
  // emergency/stop-not-confirmed while in-flight work is still acknowledged-pending.
  app.post('/api/v1/emergency/stops/:id/confirm', emergencyRoute(async (c, context) => {
    return c.json(emergencyControl.confirmStop({ context, stopId: c.req.param('id') }));
  }));

  // POST /api/v1/emergency/stops/:id/acknowledge — body { promptRunId, note? }
  // records a runtime/worker acknowledgement for one pending target. `ack:true`
  // (with no promptRunId) acknowledges every pending target of this stop.
  app.post('/api/v1/emergency/stops/:id/acknowledge', emergencyRoute(async (c, context) => {
    const stopId = c.req.param('id');
    const body = await readEmergencyBody(c);
    if ((body.promptRunId === undefined || body.promptRunId === null) && body.ack === true) {
      let report = emergencyControl.getStop({ context, stopId });
      for (const pending of report.pending ?? []) {
        report = emergencyControl.acknowledgeStop({
          context, stopId, promptRunId: pending.id, note: body.note,
        });
      }
      return c.json(report);
    }
    return c.json(emergencyControl.acknowledgeStop({
      context, stopId, promptRunId: body.promptRunId, note: body.note,
    }));
  }));

  // POST /api/v1/emergency/stops/:id/resume — explicit authorized resume; body
  // { reason?, force? }. Lifts the freeze only: cancelled work, fenced leases,
  // revoked grants/sessions, paused goals and released assignments are never
  // restored (they are reported as irreversibleEffects / goalsRequiringResume).
  app.post('/api/v1/emergency/stops/:id/resume', emergencyRoute(async (c, context) => {
    const body = await readEmergencyBody(c);
    return c.json(emergencyControl.resumeStop({
      context, stopId: c.req.param('id'), reason: body.reason, force: body.force === true,
    }));
  }));

  // Verified platform state only — counts derived from the canonical store, never invented.
  // V6.5 A09 (D2): with a session principal every account-scoped count is
  // filtered by w58-accessible ids BEFORE it is counted — projects, devices,
  // work items and pending approvals. The instance owner uses the same filter
  // as any other session (own account / readable projects / own devices /
  // accessible approvals), never a global COUNT(*). The provider/model
  // catalogue remains the shared instance-level configuration (no per-account
  // rows), and the unconfigured legacy runtime keeps the original global counts.
  app.get('/api/v1/state/summary', (c) => {
    const count = (sql, ...args) => db.prepare(sql).get(...args).c;
    const authContext = c.get('authContext') ?? null;
    const executionPolicies = DEFAULT_EXECUTION_POLICIES;
    const spendingPolicy = (() => { const p = policy.getPolicy('tenant', 'personal'); return { monthlyAdditionalBudgetCents: p.monthly_additional_budget_cents, categoriesEnabled: p.categoriesEnabled }; })();
    const cockpit = process.env.SHALL_COCKPIT_URL || 'http://localhost:5467/p/cezar/';
    if (!authContext) {
      return c.json({
        owner: { email: bootstrap.owner.email, displayName: bootstrap.owner.display_name, role: bootstrap.owner.role, bootstrapped: bootstrap.created },
        projects: count('SELECT COUNT(*) c FROM projects'),
        devices: count('SELECT COUNT(*) c FROM devices'),
        providers: count('SELECT COUNT(*) c FROM providers'),
        models: count('SELECT COUNT(*) c FROM models'),
        workItems: count('SELECT COUNT(*) c FROM work_items WHERE deleted_at IS NULL'),
        pendingApprovals: count("SELECT COUNT(*) c FROM approvals WHERE status='pending'"),
        executionPolicies,
        spendingPolicy,
        cockpit,
      });
    }
    const accessibleProjects = JSON.stringify(authzAccessibleIds(authContext, 'project', 'read'));
    const accessibleDevices = JSON.stringify(authzAccessibleIds(authContext, 'device', 'read'));
    const accessibleWorkItems = JSON.stringify(authzAccessibleIds(authContext, 'work_item', 'read'));
    const accessibleApprovals = JSON.stringify(authzAccessibleIds(authContext, 'approval', 'read'));
    return c.json({
      owner: {
        email: authContext.principal.email ?? bootstrap.owner.email,
        displayName: authContext.principal.displayName ?? bootstrap.owner.display_name,
        role: authContext.principal.platformRole ?? bootstrap.owner.role,
        bootstrapped: bootstrap.created,
      },
      projects: count('SELECT COUNT(*) c FROM projects WHERE id IN (SELECT value FROM json_each(?))', accessibleProjects),
      devices: count('SELECT COUNT(*) c FROM devices WHERE id IN (SELECT value FROM json_each(?))', accessibleDevices),
      providers: count('SELECT COUNT(*) c FROM providers'),
      models: count('SELECT COUNT(*) c FROM models'),
      workItems: count('SELECT COUNT(*) c FROM work_items WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))', accessibleWorkItems),
      pendingApprovals: count("SELECT COUNT(*) c FROM approvals WHERE status='pending' AND id IN (SELECT value FROM json_each(?))", accessibleApprovals),
      executionPolicies,
      spendingPolicy,
      cockpit,
    });
  });

  // --- Projects overview (spec §79 drill-down): real rows with live work-item counts. ---
  app.get('/api/v1/projects', (c) => {
    const activeId = workforce.getSetting('active_project')?.id ?? null;
    // Optional explicit workspace scope: the id must resolve inside the owner's
    // tenant (the same rule project creation uses) or it is a plain 404. An
    // omitted/empty workspaceId keeps the legacy unfiltered list.
    const requestedWorkspaceId = c.req.query('workspaceId');
    let workspaceId = null;
    if (requestedWorkspaceId !== undefined && requestedWorkspaceId !== '') {
      workspaceId = resolveOwnerWorkspaceId(requestedWorkspaceId, ownerIdForRequest(c));
      if (!workspaceId) return c.json({ error: 'workspace not found in the owner tenant' }, 404);
    }
    // V6.4 §5: filter the project collection by the session principal's
    // w58-accessible project ids BEFORE the per-project counts are reported.
    const authContext = c.get('authContext') ?? null;
    const allowedProjectIds = authContext ? authzAccessibleIds(authContext, 'project', 'read') : null;
    const accessClause = allowedProjectIds ? 'WHERE p.id IN (SELECT value FROM json_each(?))' : (workspaceId ? 'WHERE p.workspace_id = ?' : '');
    const accessSql = allowedProjectIds
      ? `${accessClause}${workspaceId ? ' AND p.workspace_id = ?' : ''}`
      : accessClause;
    const accessArgs = allowedProjectIds
      ? [JSON.stringify(allowedProjectIds), ...(workspaceId ? [workspaceId] : [])]
      : (workspaceId ? [workspaceId] : []);
    const rows = db.prepare(`
      SELECT p.id, p.name, p.kind, p.description, p.created_at, p.workspace_id,
             (SELECT COUNT(*) FROM work_items w WHERE w.project_id = p.id) AS work_items,
             (SELECT COUNT(*) FROM work_items w WHERE w.project_id = p.id AND w.stage NOT IN ('done','blocked')) AS open_items
      FROM projects p ${accessSql} ORDER BY p.created_at DESC`).all(...accessArgs);
    return c.json({ projects: rows.map((r) => ({ ...r, workspaceId: r.workspace_id, active: r.id === activeId })) });
  });

  // --- Project creation + activation (project-centric workspace). ----------
  // active_project is navigation state only (sidebar highlight); it is never
  // an authorization input. Project-scoped APIs require an explicit projectId.
  //
  // V6.2: resolve an EXPLICITLY named workspace in the owner's tenant. The old
  // implicit pick (first/oldest workspace by created_at, rowid) is gone: an
  // omitted/empty id resolves to null and callers must reject it. Unknown and
  // cross-tenant ids also resolve to null (never to a fallback workspace).
  const resolveOwnerWorkspaceId = (requested, ownerId = bootstrap.owner.id) => {
    if (typeof requested !== 'string') return null;
    const id = requested.trim();
    if (!id) return null;
    return db.prepare(`SELECT w.id FROM workspaces w JOIN organizations o ON o.id = w.org_id
                  JOIN users u ON u.tenant_id = o.tenant_id WHERE w.id = ? AND u.id = ?`).get(id, ownerId)?.id ?? null;
  };
  // Additive camelCase workspaceId on project API views (the raw workspace_id
  // column stays where it already was, e.g. on the POST /projects row).
  const projectView = (row) => ({ ...row, workspaceId: row.workspace_id ?? null });
  // Read the explicit workspaceId asserted on a project create/move request.
  // The JSON body and/or ?workspaceId= may carry it; when both are present they
  // must agree. There is no implicit default and no fallback to the previously
  // active project/workspace: missing/empty is a deterministic 400.
  const explicitProjectWorkspaceInput = (c, body) => {
    const queryId = c.req.query('workspaceId');
    const hasBodyId = body !== null && typeof body === 'object' && Object.prototype.hasOwnProperty.call(body, 'workspaceId');
    if (hasBodyId && queryId !== undefined && body.workspaceId !== queryId) {
      return { error: new WorkspaceLifecycleError('workspace/id-mismatch', 'workspaceId in query and body must match', 400) };
    }
    const raw = hasBodyId ? body.workspaceId : queryId;
    if (raw === undefined || raw === null) {
      return { error: new WorkspaceLifecycleError('workspace/required', 'workspaceId is required; no workspace is selected automatically', 400) };
    }
    if (typeof raw !== 'string') {
      return { error: new WorkspaceLifecycleError('workspace/invalid-input', 'workspaceId must be a non-empty string', 400, { field: 'workspaceId' }) };
    }
    const workspaceId = raw.trim();
    if (!workspaceId) {
      return { error: new WorkspaceLifecycleError('workspace/required', 'workspaceId is required; no workspace is selected automatically', 400) };
    }
    return { workspaceId };
  };
  // Validate the target of a project create/move: it must be an owner-tenant
  // workspace that the lifecycle service reports as active. Archive markers
  // live in workforce_settings, so the service (not a column) is the authority.
  const writableOwnerWorkspace = (rawWorkspaceId, ownerId = bootstrap.owner.id) => {
    const workspaceId = resolveOwnerWorkspaceId(rawWorkspaceId, ownerId);
    if (!workspaceId) {
      return { error: new WorkspaceLifecycleError('workspace/not-found', 'workspace not found in the owner tenant', 404) };
    }
    try {
      const workspace = workspaceLifecycle.get({ ownerId, workspaceId });
      if (workspace.status === 'archived') {
        return { error: new WorkspaceLifecycleError('workspace/archived', 'workspace is archived; restore it or choose an active workspace', 409, { workspaceId }) };
      }
      return { workspace };
    } catch (error) {
      if (error instanceof WorkspaceLifecycleError) return { error };
      throw error;
    }
  };
  app.post('/api/v1/projects', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.name?.trim()) return c.json({ error: 'a project name is required' }, 400);
    if (!['greenfield', 'existing'].includes(body.kind ?? 'greenfield')) return c.json({ error: 'kind must be greenfield or existing' }, 400);
    const input = explicitProjectWorkspaceInput(c, body);
    if (input.error) return workspaceError(c, input.error);
    const target = writableOwnerWorkspace(input.workspaceId, ownerIdForRequest(c));
    if (target.error) return workspaceError(c, target.error);
    // When a caller also names an organization it must be the workspace's own
    // organization (conflicting workspace/organization identifiers are refused).
    if (body.organizationId !== undefined && body.organizationId !== null && body.organizationId !== ''
      && body.organizationId !== target.workspace.organizationId) {
      return workspaceError(c, new WorkspaceLifecycleError('workspace/organization-mismatch',
        'organizationId does not match the selected workspace organization', 409,
        { workspaceId: target.workspace.id }));
    }
    const ws = target.workspace.id;
    // Validate an explicitly supplied local repository before writing any rows.
    if (body.repoPath != null) {
      try { scanRepo(body.repoPath); } catch (error) { return c.json({ error: `repository rejected: ${error.message}` }, 400); }
    }
    const id = `p_${randomUUID().slice(0, 8)}`;
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, description) VALUES (?,?,?,?,?)')
      .run(id, ws, body.name.trim(), body.kind ?? 'greenfield', body.description?.trim() || null);
    let repository = null;
    if (body.repoPath != null) {
      const result = importRepo(db, knowledge, { projectId: id, repoPath: body.repoPath });
      repository = db.prepare('SELECT * FROM repositories WHERE project_id = ? ORDER BY created_at DESC LIMIT 1').get(id) ?? null;
      if (body.repoUrl) {
        db.prepare('UPDATE repositories SET url = ? WHERE id = ?').run(body.repoUrl, repository?.id ?? '');
        db.prepare('UPDATE projects SET repo_url = ? WHERE id = ?').run(body.repoUrl, id);
      }
      if (!repository) return c.json({ error: 'repository link could not be recorded' }, 500);
      const scanned = result?.scan ? { ...result.scan, repositoryId: repository.id, defaultBranch: result.scan.git?.branch ?? null } : null;
      repository = { ...repository, scan: scanned };
    }
    workforce.setSetting('active_project', { id }); // new projects become active immediately
    return c.json({ project: projectView(db.prepare('SELECT * FROM projects WHERE id = ?').get(id)), repository }, 201);
  });

  // --- V6.2 explicit project move --------------------------------------------
  // PATCH /api/v1/projects/:id/workspace  { workspaceId, expectedWorkspaceId? }
  // `workspaceId` (body or ?workspaceId=) names the target and is required. The
  // target must be active and in the same organization as the project's current
  // workspace. Optional `expectedWorkspaceId` is a stale-write precondition: a
  // mismatch is 409 and changes nothing. Moving never deletes project data and
  // never changes the navigation-only active_project setting.
  app.patch('/api/v1/projects/:id/workspace', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => ({}));
    const assertedProjectIds = [body?.projectId, c.req.query('projectId')]
      .filter((value) => value !== undefined && value !== null && value !== '');
    if (assertedProjectIds.some((value) => value !== id)) {
      return c.json({ error: 'projectId does not match the project in the path' }, 400);
    }
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
    if (!project) return c.json({ error: 'project not found' }, 404);
    const input = explicitProjectWorkspaceInput(c, body);
    if (input.error) return workspaceError(c, input.error);
    const target = writableOwnerWorkspace(input.workspaceId, ownerIdForRequest(c));
    if (target.error) return workspaceError(c, target.error);
    const current = db.prepare('SELECT id, org_id FROM workspaces WHERE id = ?').get(project.workspace_id);
    if (current && target.workspace.organizationId !== current.org_id) {
      return workspaceError(c, new WorkspaceLifecycleError('workspace/organization-mismatch',
        'a project can only move to a workspace in the same organization', 409,
        { projectId: id, workspaceId: target.workspace.id }));
    }
    const expected = body?.expectedWorkspaceId;
    if (expected !== undefined && expected !== null && expected !== '') {
      if (typeof expected !== 'string' || expected.trim() !== project.workspace_id) {
        return workspaceError(c, new WorkspaceLifecycleError('project/workspace-conflict',
          'project is not in the expected workspace', 409,
          { projectId: id, expectedWorkspaceId: expected, currentWorkspaceId: project.workspace_id }));
      }
    }
    const previousWorkspaceId = project.workspace_id;
    if (previousWorkspaceId === target.workspace.id) {
      return c.json({ project: projectView(project), moved: false, previousWorkspaceId });
    }
    const update = db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ? AND workspace_id = ?')
      .run(target.workspace.id, id, previousWorkspaceId);
    if (update.changes !== 1) {
      return workspaceError(c, new WorkspaceLifecycleError('project/workspace-conflict',
        'project workspace changed before the move could be applied', 409, { projectId: id }));
    }
    return c.json({
      project: projectView(db.prepare('SELECT * FROM projects WHERE id = ?').get(id)),
      moved: true,
      previousWorkspaceId,
    });
  });

  // --- V6.2 owner-scoped workspace lifecycle API ----------------------------
  // All authorization uses the server-bound bootstrap owner; a caller-supplied
  // ownerId is never read. WorkspaceLifecycleError.status/code/details pass
  // through as-is, while existing endpoints keep using productError unchanged.
  const workspaceError = (c, error) => {
    if (error instanceof WorkspaceLifecycleError || Number.isInteger(error?.status)) {
      return c.json({
        error: error.message ?? 'workspace request failed',
        ...(error.code !== undefined ? { code: error.code } : {}),
        ...(error.details !== undefined ? { details: error.details } : {}),
      }, Number.isInteger(error.status) ? error.status : 400);
    }
    return productError(c, error);
  };
  // Path and request-body/query workspace ids must agree when both are given.
  const workspaceRouteId = (c, body) => {
    const pathId = c.req.param('id');
    const asserted = [body?.workspaceId, body?.id, c.req.query('workspaceId'), c.req.query('id')]
      .filter((value) => value !== undefined && value !== null && value !== '');
    return asserted.every((value) => value === pathId) ? pathId : null;
  };
  const workspaceQueryBoolean = (value) => {
    if (value === undefined) return undefined;
    if (value === 'true' || value === '1') return true;
    if (value === 'false' || value === '0') return false;
    return value; // let the service reject anything else with workspace/invalid-input
  };

  app.get('/api/v1/workspaces', (c) => {
    try {
      const organizationId = c.req.query('organizationId');
      const includeArchived = workspaceQueryBoolean(c.req.query('includeArchived'));
      const workspaces = workspaceListForRequest(c, {
        ...(organizationId !== undefined && organizationId !== '' ? { organizationId } : {}),
        ...(includeArchived !== undefined ? { includeArchived } : {}),
      });
      return c.json({ workspaces });
    } catch (error) { return workspaceError(c, error); }
  });

  app.post('/api/v1/workspaces', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const workspace = workspaceLifecycle.create({
        ownerId: ownerIdForRequest(c),
        organizationId: body?.organizationId,
        name: body?.name,
      });
      return c.json({ workspace }, 201);
    } catch (error) { return workspaceError(c, error); }
  });

  app.get('/api/v1/workspaces/:id', (c) => {
    try {
      return c.json({ workspace: workspaceGetForRequest(c, c.req.param('id')) });
    } catch (error) { return workspaceError(c, error); }
  });

  app.patch('/api/v1/workspaces/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const workspaceId = workspaceRouteId(c, body);
    if (!workspaceId) return c.json({ error: 'workspaceId in the request must match the workspace in the path' }, 400);
    try {
      return c.json({ workspace: workspaceLifecycle.update({ ownerId: ownerIdForRequest(c), workspaceId, name: body?.name }) });
    } catch (error) { return workspaceError(c, error); }
  });

  const workspaceAction = (method) => async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const workspaceId = workspaceRouteId(c, body);
    if (!workspaceId) return c.json({ error: 'workspaceId in the request must match the workspace in the path' }, 400);
    try {
      return c.json({ workspace: workspaceLifecycle[method]({ ownerId: ownerIdForRequest(c), workspaceId }) });
    } catch (error) { return workspaceError(c, error); }
  };
  app.post('/api/v1/workspaces/:id/default', workspaceAction('setDefault'));
  app.post('/api/v1/workspaces/:id/archive', workspaceAction('archive'));
  app.post('/api/v1/workspaces/:id/restore', workspaceAction('restore'));

  app.delete('/api/v1/workspaces/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const workspaceId = workspaceRouteId(c, body);
    if (!workspaceId) return c.json({ error: 'workspaceId in the request must match the workspace in the path' }, 400);
    try {
      return c.json(workspaceLifecycle.delete({
        ownerId: ownerIdForRequest(c),
        workspaceId,
        confirmName: body?.confirmName,
        moveProjectsTo: body?.moveProjectsTo,
      }));
    } catch (error) { return workspaceError(c, error); }
  });

  // --- V6.4 §5 explicit resource shares (owner/manager API) -------------------
  // Stable UI paths:
  //   GET  /api/v1/shares?resourceType=&resourceId=&includeInactive=
  //   GET  /api/v1/shares/mine?includeInactive=      (recipient view, see below)
  //   POST /api/v1/shares { accountId, resourceType, resourceId, actions, expiresAt? }
  //   POST /api/v1/shares/:id/revoke { reason? }
  //   GET  /api/v1/shares/audit?shareId=&limit=
  // Every response is no-store. Errors use {error, code} (plus safe details).
  // The actor account is never read from the body/query.
  const shareIncludeInactive = (c) => {
    const raw = c.req.query('includeInactive');
    if (raw === undefined) return undefined;
    if (raw === 'true' || raw === '1') return true;
    if (raw === 'false' || raw === '0' || raw === '') return false;
    return null;
  };

  // V6.4 A06 recipient view — the shares THIS account holds. The account is
  // derived only from the verified session principal (`authContext`) or, in
  // legacy unconfigured mode, from the bootstrap owner account. A query/body
  // `accountId` is never read. Shares are filtered to the holder's exact
  // account AND its tenant; revoked/expired rows are excluded by default and
  // returned (with revokedAt/active) only with includeInactive=true. The
  // response is the plain ShareView (no token/secret material).
  // Registered before any `/api/v1/shares` route so no dynamic path shadows it.
  app.get('/api/v1/shares/mine', (c) => {
    c.header('cache-control', 'no-store');
    try {
      const includeInactive = shareIncludeInactive(c);
      if (includeInactive === null) return shareHttpError(c, 400, 'shares/invalid-input', 'includeInactive must be a boolean', { field: 'includeInactive' });
      const context = c.get('authContext') ?? null;
      const accountId = context ? context.principal.accountId : legacyShareActorAccountId();
      const holder = db.prepare(`SELECT u.tenant_id AS tenantId
        FROM shall_accounts a JOIN users u ON u.id = a.user_id WHERE a.id = ?`).get(accountId);
      if (!holder) return shareHttpError(c, 404, 'shares/target-not-found', 'account not found');
      const shares = resourceShareService.listSharesForAccount({
        accountId,
        ...(includeInactive !== undefined ? { includeInactive } : {}),
      }).filter((share) => share.tenantId === holder.tenantId);
      return c.json({ shares });
    } catch (error) { return shareRouteError(c, error); }
  });

  app.get('/api/v1/shares', (c) => {
    c.header('cache-control', 'no-store');
    try {
      const includeInactive = shareIncludeInactive(c);
      if (includeInactive === null) return shareHttpError(c, 400, 'shares/invalid-input', 'includeInactive must be a boolean', { field: 'includeInactive' });
      const { service, actorAccountId } = shareServiceForRequest(c);
      const shares = service.listShares({
        actorAccountId,
        resourceType: c.req.query('resourceType'),
        resourceId: c.req.query('resourceId'),
        ...(includeInactive !== undefined ? { includeInactive } : {}),
      });
      return c.json({ shares });
    } catch (error) { return shareRouteError(c, error); }
  });

  app.post('/api/v1/shares', async (c) => {
    c.header('cache-control', 'no-store');
    try {
      const body = await readShareBody(c);
      if (body === null) return shareHttpError(c, 400, 'shares/invalid-input', 'request body must be a JSON object');
      const { service, actorAccountId } = shareServiceForRequest(c);
      const share = service.createShare({
        actorAccountId,
        accountId: body.accountId,
        resourceType: body.resourceType,
        resourceId: body.resourceId,
        actions: body.actions,
        ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt } : {}),
      });
      return c.json({ share }, 201);
    } catch (error) { return shareRouteError(c, error); }
  });

  app.post('/api/v1/shares/:id/revoke', async (c) => {
    c.header('cache-control', 'no-store');
    try {
      const body = await readShareBody(c);
      if (body === null) return shareHttpError(c, 400, 'shares/invalid-input', 'request body must be a JSON object');
      const { service, actorAccountId } = shareServiceForRequest(c);
      const share = service.revokeShare({
        actorAccountId,
        shareId: c.req.param('id'),
        ...(body.reason !== undefined ? { reason: body.reason } : {}),
      });
      return c.json({ share });
    } catch (error) { return shareRouteError(c, error); }
  });

  app.get('/api/v1/shares/audit', (c) => {
    c.header('cache-control', 'no-store');
    try {
      const rawLimit = c.req.query('limit');
      let limit;
      if (rawLimit !== undefined) {
        if (!/^\d+$/.test(rawLimit)) return shareHttpError(c, 400, 'shares/invalid-input', 'limit must be an integer between 1 and 500', { field: 'limit' });
        limit = Number(rawLimit);
      }
      const { service, actorAccountId } = shareServiceForRequest(c);
      const shareId = c.req.query('shareId');
      const events = service.listAudit({
        actorAccountId,
        shareId,
        ...(limit !== undefined ? { limit } : {}),
      });
      return c.json({ shareId, events });
    } catch (error) { return shareRouteError(c, error); }
  });

  app.post('/api/v1/projects/:id/activate', (c) => {
    const p = db.prepare('SELECT id FROM projects WHERE id = ?').get(c.req.param('id'));
    if (!p) return c.json({ error: 'not found' }, 404);
    workforce.setSetting('active_project', { id: p.id });
    return c.json({ active: p.id });
  });

  // --- Project workspace: context, structure, and domain knowledge (spec §86–§88). ---
  app.get('/api/v1/projects/:id/context', (c) => {
    const id = c.req.param('id');
    const asserted = c.req.query('projectId');
    if (asserted != null && asserted !== id) return c.json({ error: 'projectId does not match the project in the path' }, 400);
    const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
    if (!p) return c.json({ error: 'not found' }, 404);
    const items = db.prepare(`SELECT id, title, kind, stage, priority, classification, created_at, deleted_at
      FROM work_items WHERE project_id = ? ORDER BY created_at DESC LIMIT 100`).all(p.id);
    return c.json({
      project: projectView(p),
      workItems: items,
      coverage: knowledge.coverage(p.id),
      records: knowledge.list({ projectId: p.id }).map((r) => ({
        id: r.id, category: r.category, docVersion: r.doc_version, verificationStatus: r.verification_status,
        classification: r.classification, createdAt: r.created_at, preview: r.content.slice(0, 240),
      })),
    });
  });

  app.get('/api/v1/projects/:id/context/export', (c) => {
    const id = c.req.param('id');
    const asserted = c.req.query('projectId');
    if (asserted != null && asserted !== id) return c.json({ error: 'projectId does not match the project in the path' }, 400);
    const p = db.prepare('SELECT id FROM projects WHERE id = ?').get(id);
    if (!p) return c.json({ error: 'not found' }, 404);
    return c.json(knowledge.exportPackage(p.id));
  });

  // --- Repo onboarding (spec §5): only ever an explicit owner-typed path;
  // the import is read-only and the authorization is audit-logged. ---
  app.post('/api/v1/projects/:id/import-repo', async (c) => {
    const p = db.prepare('SELECT id FROM projects WHERE id = ?').get(c.req.param('id'));
    if (!p) return c.json({ error: 'not found' }, 404);
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = importRepo(db, knowledge, { projectId: p.id, repoPath: body.path });
      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  // --- GitHub integration (Phase 15): live git/gh status for a linked repo.
  // Read-only: status, branch tracking, recent commits. Never mutates. ---
  app.get('/api/v1/projects/:id/github', async (c) => {
    const p = db.prepare('SELECT id, name, repo_url, repo_path FROM projects WHERE id = ?').get(c.req.param('id'));
    if (!p) return c.json({ error: 'not found' }, 404);
    if (!p.repo_path) return c.json({ linked: false, repoUrl: p.repo_url ?? null });
    const { execFile } = await import('node:child_process');
    const run = (cmd, args) => new Promise((resolve) => {
      execFile(cmd, args, { cwd: p.repo_path, encoding: 'utf8', timeout: 10_000 }, (err, stdout) => resolve(err ? null : stdout.trim()));
    });
    const [branch, status, log, porcelain] = await Promise.all([
      run('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
      run('git', ['status', '-sb']),
      run('git', ['log', '-5', '--format=%h%x09%ci%x09%s']),
      run('git', ['status', '--porcelain']),
    ]);
    const trackLine = (status ?? '').split('\n')[0] ?? '';
    const ahead = /ahead (\d+)/.exec(trackLine)?.[1] ?? '0';
    const behind = /behind (\d+)/.exec(trackLine)?.[1] ?? '0';
    const commits = (log ?? '').split('\n').filter(Boolean).map((l) => {
      const [hash, date, ...msg] = l.split('\t');
      return { hash, date: (date ?? '').slice(0, 16), message: msg.join('\t') };
    });
    const dirty = porcelain != null ? porcelain.split('\n').filter(Boolean).length : null;
    return c.json({
      linked: true, repoUrl: p.repo_url, repoPath: p.repo_path, branch,
      ahead: Number(ahead), behind: Number(behind), uncommittedFiles: dirty, commits,
    });
  });

  // --- Isolated worktrees (project-scoped lifecycle over repositories/worktrees).
  // Every route names its project explicitly; a repository or worktree from
  // another project is indistinguishable from a missing one (404). The module
  // owns git/path safety — these routes only map WorktreeError codes to HTTP.
  const WORKTREE_ERROR_STATUS = {
    'worktree/invalid-argument': 400,
    'worktree/invalid-path': 400,
    'worktree/path-invalid': 400,
    'worktree/branch-invalid': 400,
    'worktree/base-ref-invalid': 400,
    'worktree/path-inside-source': 400,
    'worktree/refuse-repository-root': 400,
    'worktree/refuse-source-root': 400,
    'worktree/repository-invalid': 400,
    'worktree/repository-not-git': 400,
    'worktree/repository-not-root': 400,
    'worktree/branch-forbidden': 409,
    'worktree/branch-exists': 409,
    'worktree/branch-protected': 409,
    'worktree/active-exists': 409,
    'worktree/path-exists': 409,
    'worktree/path-recorded': 409,
    'worktree/path-conflict': 409,
    'worktree/dirty': 409,
    'worktree/not-registered': 409,
    'worktree/branch-delete-failed': 409,
    'worktree/repository-missing': 409,
    'worktree/repository-not-found': 404,
    'worktree/not-found': 404,
    'worktree/git-unavailable': 503,
    'worktree/git-timeout': 504,
  };
  const worktreeErrorResponse = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : '';
    if (error instanceof WorktreeError || code.startsWith('worktree/')) {
      return c.json({
        error: error.message ?? code,
        code,
        ...(error.details !== undefined ? { details: error.details } : {}),
      }, WORKTREE_ERROR_STATUS[code] ?? 500);
    }
    return c.json({ error: error?.message ? `worktree operation failed: ${error.message}` : 'worktree operation failed' }, 500);
  };
  const projectOrgId = (projectId) => db.prepare(`
    SELECT w.org_id FROM projects p JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?`).get(projectId)?.org_id ?? null;

  // Repositories linked to the explicit project (id, name, default branch and
  // local path) — the source list for the worktree create form.
  app.get('/api/v1/projects/:projectId/repositories', (c) => {
    const projectId = c.req.param('projectId');
    const asserted = c.req.query('projectId');
    if (asserted != null && asserted !== projectId) return c.json({ error: 'projectId does not match the project in the path' }, 400);
    const scope = explicitProject(projectId);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const repositories = db.prepare(`
      SELECT id, project_id, provider, owner, name, url, default_branch, local_path, created_at
      FROM repositories WHERE project_id = ? ORDER BY created_at ASC, id ASC`).all(scope.projectId);
    return c.json({ projectId: scope.projectId, repositories });
  });

  // Worktrees owned by the explicit project through repositories.project_id.
  // Optional ?repositoryId= narrows to one repository that must belong to it.
  app.get('/api/v1/projects/:projectId/worktrees', (c) => {
    const projectId = c.req.param('projectId');
    const asserted = c.req.query('projectId');
    if (asserted != null && asserted !== projectId) return c.json({ error: 'projectId does not match the project in the path' }, 400);
    const scope = explicitProject(projectId);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const repositoryId = c.req.query('repositoryId');
    if (repositoryId != null) {
      if (!repositoryId.trim()) return c.json({ error: 'repositoryId must be a non-empty string when given' }, 400);
      const owned = db.prepare('SELECT id FROM repositories WHERE id = ? AND project_id = ?').get(repositoryId, scope.projectId);
      if (!owned) return c.json({ error: 'repository not found in project' }, 404);
    }
    let rows;
    try {
      rows = listWorktrees(db, repositoryId ?? undefined);
    } catch (error) {
      return worktreeErrorResponse(c, error);
    }
    if (!repositoryId) {
      const owned = new Set(db.prepare('SELECT id FROM repositories WHERE project_id = ?').all(scope.projectId).map((r) => r.id));
      rows = rows.filter((row) => owned.has(row.repository_id));
    }
    return c.json({ projectId: scope.projectId, worktrees: rows });
  });

  // Create an isolated linked worktree on a fresh branch. Body:
  // { repositoryId, branch, baseRef?, path?, agentId? }. The repository must
  // belong to the path project; a supplied agent must belong to its org.
  app.post('/api/v1/projects/:projectId/worktrees', async (c) => {
    const projectId = c.req.param('projectId');
    const body = await c.req.json().catch(() => ({}));
    if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'a JSON object body is required' }, 400);
    if (c.req.query('projectId') != null && c.req.query('projectId') !== projectId) {
      return c.json({ error: 'projectId does not match the project in the path' }, 400);
    }
    if (body.projectId != null && body.projectId !== projectId) {
      return c.json({ error: 'projectId does not match the project in the path' }, 400);
    }
    const scope = explicitProject(projectId);
    if (scope.error) return c.json({ error: scope.error }, scope.status);

    const { repositoryId, branch } = body;
    if (typeof repositoryId !== 'string' || !repositoryId.trim()) return c.json({ error: 'repositoryId is required' }, 400);
    const repository = db.prepare('SELECT id, project_id FROM repositories WHERE id = ?').get(repositoryId);
    if (!repository || repository.project_id !== scope.projectId) return c.json({ error: 'repository not found in project' }, 404);
    if (typeof branch !== 'string' || !branch.trim()) return c.json({ error: 'branch is required' }, 400);

    const baseRef = body.baseRef == null || body.baseRef === '' ? undefined : body.baseRef;
    if (baseRef !== undefined && (typeof baseRef !== 'string' || !baseRef.trim())) {
      return c.json({ error: 'baseRef must be a non-empty string when given' }, 400);
    }
    const explicitPath = body.path == null || body.path === '' ? null : body.path;
    if (explicitPath !== null && (typeof explicitPath !== 'string' || !explicitPath.trim())) {
      return c.json({ error: 'path must be a non-empty string when given' }, 400);
    }
    const agentId = body.agentId == null || body.agentId === '' ? null : body.agentId;
    if (agentId !== null) {
      if (typeof agentId !== 'string' || !agentId.trim()) return c.json({ error: 'agentId must be a non-empty string when given' }, 400);
      const agent = db.prepare('SELECT id, org_id FROM agent_definitions WHERE id = ?').get(agentId);
      if (!agent || !projectOrgId(scope.projectId) || agent.org_id !== projectOrgId(scope.projectId)) {
        return c.json({ error: 'agent does not belong to the project organization', code: 'worktree/agent-outside-organization' }, 400);
      }
    }

    try {
      const row = await createIsolatedWorktree(db, {
        repositoryId, branch,
        baseRef,
        path: explicitPath,
        agentId,
      });
      return c.json(row, 201);
    } catch (error) {
      return worktreeErrorResponse(c, error);
    }
  });

  // Release a worktree (soft state change — the row is preserved). The body
  // must name { projectId }; force/deleteBranch are explicit booleans. Dirty
  // worktrees are refused with 409 worktree/dirty unless force is true.
  app.post('/api/v1/worktrees/:worktreeId/release', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'a JSON object body is required' }, 400);
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const worktreeId = c.req.param('worktreeId');
    const row = db.prepare(`
      SELECT w.id, r.project_id AS repository_project_id
      FROM worktrees w JOIN repositories r ON r.id = w.repository_id WHERE w.id = ?`).get(worktreeId);
    if (!row || row.repository_project_id !== scope.projectId) return c.json({ error: 'worktree not found in project' }, 404);
    if (body.force != null && typeof body.force !== 'boolean') return c.json({ error: 'force must be a boolean' }, 400);
    if (body.deleteBranch != null && typeof body.deleteBranch !== 'boolean') return c.json({ error: 'deleteBranch must be a boolean' }, 400);
    try {
      const updated = await releaseWorktree(db, worktreeId, {
        force: body.force === true,
        deleteBranch: body.deleteBranch === true,
      });
      return c.json(updated);
    } catch (error) {
      return worktreeErrorResponse(c, error);
    }
  });

  // --- Multi-cloud operations (Phase 18, §119/§158): live read-only AWS
  // inventory through the allowlisted adapter. Read-only is a hard gate —
  // provisioning/paid operations are rejected in the adapter itself. ---
  app.get('/api/v1/cloud/inventory', async (c) => {
    try {
      const { createCloudAdapters } = await import('@shall/shall-cloud');
      const aws = createCloudAdapters().aws;
      const [resources, caps] = [await aws.listResources(), aws.capabilities()];
      return c.json({
        provider: 'aws', readOnly: true, capabilities: caps,
        resources, count: resources.length,
        gate: 'read-only until a scoped, expiring owner authorization exists (§158); connection ≠ provisioning',
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      return c.json({ error: err.message, gate: 'inventory unavailable — credentials or CLI missing' }, 502);
    }
  });

  // --- Outcomes (REQ-029/031): DORA-style flow metrics + completed-work
  // report, all computed from real transition history. In-app notifications. ---
  const notifications = new NotificationCenter(db);
  app.get('/api/v1/outcomes', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    return c.json({ scope: scope.projectId, projectId: scope.projectId, dora: doraMetrics(db, scope.projectId), report: outcomesReport(db, scope.projectId) });
  });
  app.get('/api/v1/notifications', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const args = notificationScopeArgs(scope.projectId);
    const unreadOnly = c.req.query('unread') === '1';
    const rows = db.prepare(`SELECT n.* FROM notifications n
      WHERE ${NOTIFICATION_SCOPE_SQL} ${unreadOnly ? 'AND n.read_at IS NULL' : ''}
      ORDER BY n.created_at DESC LIMIT 50`).all(...args);
    const unread = db.prepare(`SELECT COUNT(*) c FROM notifications n
      WHERE n.read_at IS NULL AND ${NOTIFICATION_SCOPE_SQL}`).get(...args).c;
    return c.json({ projectId: scope.projectId, notifications: rows, unread });
  });
  app.post('/api/v1/notifications/:id/read', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const id = c.req.param('id');
    const owned = db.prepare(`SELECT n.id FROM notifications n WHERE n.id = ? AND ${NOTIFICATION_SCOPE_SQL}`)
      .get(id, ...notificationScopeArgs(scope.projectId));
    if (!owned) return c.json({ error: 'notification not found in the explicit project' }, 404);
    return c.json(notifications.markRead(id));
  });
  app.post('/api/v1/notifications/read-all', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const result = db.prepare(`UPDATE notifications AS n SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE n.read_at IS NULL AND ${NOTIFICATION_SCOPE_SQL}`).run(...notificationScopeArgs(scope.projectId));
    return c.json({ read: 'all', projectId: scope.projectId, marked: Number(result.changes ?? 0) });
  });

  // --- Cost dashboard (§31, ADR-004): the $0 posture made visible. AWS Budgets
  // describe-budgets is free and read-only; Cost Explorer stays blocked
  // ($0.01/request violates the policy) — stated honestly, never probed. ---
  app.get('/api/v1/cost', async (c) => {
    let budgets = null;
    let budgetError = null;
    try {
      const { createCloudAdapters } = await import('@shall/shall-cloud');
      const aws = createCloudAdapters().aws;
      if (aws && typeof aws.cli === 'function') {
        const b = await aws.cli(['budgets', 'describe-budgets', '--account-id', '990597228737']);
        budgets = (b?.Budgets ?? []).map((x) => ({
          name: x.BudgetName,
          limit: x.BudgetLimit ? { amount: x.BudgetLimit.Amount, unit: x.BudgetLimit.Unit } : null,
          actual: x.CalculatedSpend?.ActualSpend ? { amount: x.CalculatedSpend.ActualSpend.Amount, unit: x.CalculatedSpend.ActualSpend.Unit } : null,
          forecast: x.CalculatedSpend?.ForecastedSpend ? { amount: x.CalculatedSpend.ForecastedSpend.Amount, unit: x.CalculatedSpend.ForecastedSpend.Unit } : null,
          type: x.BudgetType, timeUnit: x.TimeUnit,
        }));
      }
    } catch (err) { budgetError = err.message; }
    const providerRows = db.prepare('SELECT kind, auth_status FROM providers').all();
    // cloud_connections is created lazily by @shall/shall-cloud when the first
    // connection is recorded. A fresh data directory has no such table yet —
    // report an honest empty list instead of failing the whole cost dashboard.
    let connections = [];
    let connectionsUnavailable = false;
    try {
      connections = db.prepare('SELECT provider, account_id, created_at FROM cloud_connections ORDER BY created_at DESC LIMIT 5').all();
    } catch { connectionsUnavailable = true; }
    return c.json({
      policy: {
        rule: '$0 additional spending (ADR-004)',
        localInference: 'all local models run free on this machine',
        subscriptions: 'commercial providers use your existing subscriptions — no metered API keys are configured anywhere',
        paidApis: 'none configured; categories C-F require a scoped, expiring owner authorization before any paid operation',
        costExplorer: 'AWS Cost Explorer intentionally not queried ($0.01/request)',
      },
      aws: {
        accountId: '990597228737', sharedAccount: 'kiorly-clinics (read-only, do-not-deploy verdict in §31 assessment)',
        budgets, budgetError,
        connections, connectionsUnavailable,
      },
      providers: providerRows,
      generatedAt: new Date().toISOString(),
    });
  });

  // --- My Devices (spec §20–23). Local single-owner bootstrap: pairing codes are
  // issued to the bootstrapped owner; full auth middleware lands with Phase 3 UI. ---
  app.get('/api/v1/devices', (c) => {
    devices.reconcileOffline();
    const authContext = c.get('authContext') ?? null;
    if (!authContext) {
      return c.json({ devices: devices.listForUser(bootstrap.owner.id).map((d) => ({ ...d, public_key: undefined })) });
    }
    // V6.4 A05: devices are user-owned. Only the session user's own rows are
    // considered (never a tenant/org listing, never another user's device),
    // then narrowed to w58's readable device ids (which also drops revoked
    // devices). A shared device is intentionally not listed here.
    const allowed = new Set(authzAccessibleIds(authContext, 'device', 'read'));
    const rows = devices.listForUser(authContext.principal.userId).filter((device) => allowed.has(device.id));
    return c.json({ devices: rows.map((d) => ({ ...d, public_key: undefined })) });
  });

  app.post('/api/v1/devices/pairing', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      // Pairing always binds to the verified session user (ownerIdForRequest
      // equals bootstrap.owner.id when auth is unconfigured).
      return c.json(devices.createPairingToken({ userId: ownerIdForRequest(c), label: body.label ?? null, permissionProfile: body.permissionProfile ?? 'operator' }), 201);
    } catch (error) { return c.json({ error: error.message }, 400); }
  });

  app.post('/api/v1/devices/enroll', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = devices.enroll({ code: body.code, name: body.name, os: body.os, arch: body.arch, agentVersion: body.agentVersion, publicKeyPem: body.publicKeyPem ?? null });
      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  app.post('/api/v1/devices/:id/heartbeat', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(devices.heartbeat({ deviceId: c.req.param('id'), state: body.state, telemetry: body.telemetry }));
    } catch (err) {
      return c.json({ error: err.message }, 403);
    }
  });

  app.post('/api/v1/devices/:id/revoke', (c) => {
    try {
      devices.revoke(c.req.param('id'));
      return c.json({ revoked: true });
    } catch (err) {
      return c.json({ error: err.message }, 404);
    }
  });

  // --- Local Models (spec §49–67). Catalog entries from the canonical store only;
  // scores are the latest recorded per model (never estimated here). ---
  app.get('/api/v1/models', (c) => {
    const rows = db.prepare(`
      SELECT m.id, m.source, m.identifier, m.publisher, m.family, m.params_total, m.params_active,
             m.quantization, m.context_window, m.license, m.lifecycle, m.verified_at,
             (SELECT json_object('total', ms.total, 'level', ms.level, 'coverage', ms.evidence_coverage,
                                 'confidence', ms.confidence, 'categories', json(ms.categories_json))
              FROM model_scores ms
              WHERE ms.model_id = m.id ORDER BY ms.scored_at DESC LIMIT 1) AS latest_score_json,
             (SELECT json_group_array(json_object('device_id', mi.device_id, 'engine', mi.engine, 'state', mi.state))
              FROM model_installations mi WHERE mi.model_id = m.id) AS installations_json
      FROM models m ORDER BY m.discovered_at DESC`).all();
    const shapeScore = (raw) => {
      if (!raw) return null;
      const s = JSON.parse(raw);
      const categories = typeof s.categories === 'string' ? JSON.parse(s.categories) : (s.categories ?? {});
      // displayTotal: recorded total when present; otherwise the honest weighted
      // mean over the categories that were actually scored (never fabricated).
      let displayTotal = s.total;
      if (displayTotal == null) {
        const scored = Object.values(categories).filter((c) => c?.status === 'scored' && c?.value != null);
        const wsum = scored.reduce((a, c) => a + (c.weight ?? 1), 0);
        if (scored.length && wsum > 0) displayTotal = Math.round(scored.reduce((a, c) => a + c.value * (c.weight ?? 1), 0) / wsum * 10) / 10;
      }
      return { total: s.total, displayTotal, level: s.level, coverage: s.coverage, confidence: s.confidence, categories };
    };
    return c.json({
      models: rows.map((r) => ({
        ...r,
        latest_score_json: undefined,
        installations_json: undefined,
        latestScore: shapeScore(r.latest_score_json),
        installations: JSON.parse(r.installations_json ?? '[]'),
      })),
      note: 'Catalog data only. Benchmark scores appear here once Phase 14 verification runs.',
    });
  });

  // --- Data classification enforcement (spec §135) — decisions made in code. ---
  app.post('/api/v1/classification/check-flow', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(checkFlow({ dataClass: body.dataClass, channel: body.channel }));
  });

  app.post('/api/v1/classification/guard', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(guardAiRequest({ payload: body.payload, dataClass: body.dataClass, channel: body.channel, contentClassifier: classifyContent }));
  });

  app.get('/api/v1/classification/classes', (c) => c.json({ dataClasses: DATA_CLASSES }));

  // --- Approval workflow (spec §45–§46). Pending items surface on the shell. ---
  // V7 C1: auth-mode `step`/`criterion` targets now resolve through w58
  // (principalAuthorization resolves the exact current goal revision), the
  // actor is always the DB-derived principal (body actor/approver/
  // requestedBy/decidedBy are ignored), and a decision can carry the digest
  // it was shown. Additive display context comes from approval.context audit
  // rows; it is never an authority for a decision.
  app.get('/api/v1/approvals', (c) => {
    const rows = approvals.list({ status: c.req.query('status') ?? null });
    const authContext = c.get('authContext') ?? null;
    const contexts = approvalContextMap();
    const decorate = (row) => decorateApprovalRow(row, contexts.get(row.id) ?? null, authContext);
    if (!authContext) return c.json({ approvals: rows.map(decorate) });
    // w58 resolves each approval's scope/scope_id target on every call; keep
    // only the approvals whose target is readable by this principal.
    const allowed = new Set(authzAccessibleIds(authContext, 'approval', 'read'));
    return c.json({ approvals: rows.filter((approval) => allowed.has(approval.id)).map(decorate) });
  });

  app.post('/api/v1/approvals', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.kind || !body.scope || !body.scopeId) return c.json({ error: 'kind, scope and scopeId are required' }, 400);
    const scopeName = String(body.scope).trim().toLowerCase();
    let binding = null;
    if (AUTHZ_APPROVAL_STEP_SCOPES.has(scopeName)) {
      const target = resolveApprovalCriterionTarget(body.scopeId);
      if (!target.ok) return c.json({ error: target.message, code: target.code }, target.status);
      if (body.goalId !== undefined && body.goalId !== target.goalId) {
        return c.json({ error: 'goalId does not match the exact goal that defines this criterion', code: 'approval/target-changed' }, 409);
      }
      if (body.revision !== undefined && Number(body.revision) !== target.revision) {
        return c.json({ error: 'revision does not match the criterion current goal revision', code: 'approval/revision-mismatch' }, 409);
      }
      if (body.criterionHash !== undefined && body.criterionHash !== target.criterionHash) {
        return c.json({ error: 'criterionHash does not match the current criterion definition', code: 'approval/criterion-mismatch' }, 409);
      }
      const criterionId = typeof body.scopeId === 'string' ? body.scopeId.trim() : '';
      binding = approvalBindingFor(scopeName, criterionId);
      if (!binding) return c.json({ error: 'criterion binding could not be resolved', code: 'approval/unbound' }, 409);
    }
    let ttlMs = body.ttlMs;
    if (ttlMs !== undefined) {
      ttlMs = Number(ttlMs);
      if (!Number.isFinite(ttlMs)) return c.json({ error: 'ttlMs must be a finite number', code: 'approval/invalid-request' }, 400);
    }
    const r = approvals.request({ kind: body.kind, scope: body.scope, scopeId: body.scopeId, payload: body.payload, requestedBy: ownerIdForRequest(c), ttlMs });
    const row = db.prepare('SELECT id, kind, scope, scope_id, payload_hash, expires_at FROM approvals WHERE id = ?').get(r.id);
    recordApprovalContext({
      id: r.id, kind: row.kind, scope: row.scope, scopeId: row.scope_id,
      payloadHash: r.payloadHash, expiresAt: row.expires_at,
    }, body, binding);
    return c.json({
      ...r, expiresAt: row.expires_at,
      ...(binding ? {
        goalId: binding.goalId, stepId: binding.criterionId, revision: binding.revision,
        criterionHash: binding.criterionHash, binding,
      } : {}),
    }, 201);
  });

  app.post('/api/v1/approvals/:id/decide', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const id = c.req.param('id');
    const decidedBy = ownerIdForRequest(c);
    const decision = APPROVAL_DECISION_ALIASES[String(input.decision ?? '').trim().toLowerCase()] ?? null;
    if (!decision) return c.json({ error: "decision must be 'approved' or 'rejected'", code: 'approval/invalid-decision' }, 400);
    const reason = approvalText(input.reason ?? input.note ?? input.message, 2000);
    if (decision === 'request_changes' && !reason) {
      return c.json({ error: 'request_changes requires a non-empty reason', code: 'approval/reason-required' }, 400);
    }
    const row = db.prepare('SELECT * FROM approvals WHERE id = ?').get(id);
    if (!row) return c.json({ error: `approval not found: ${id}`, code: 'approval/not-found' }, 404);
    if (row.status !== 'pending') {
      return c.json({ error: `approval ${id} is ${row.status} — decisions are final`, code: 'approval/already-decided' }, row.status === 'expired' ? 400 : 409);
    }
    if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
      db.prepare("UPDATE approvals SET status = 'expired' WHERE id = ?").run(id);
      approvalAudit('approval.expired', { id, reason: 'expired before decision' });
      return c.json({ error: `approval ${id} has expired`, code: 'approval/expired' }, 400);
    }
    // a supplied digest must equal the payload sha256 the runtime persisted.
    if (input.digest !== undefined || input.payloadHash !== undefined) {
      const supplied = input.digest ?? input.payloadHash;
      if (typeof supplied !== 'string' || supplied !== row.payload_hash) {
        db.prepare("UPDATE approvals SET status = 'invalidated' WHERE id = ? AND status = 'pending'").run(id);
        approvalAudit('approval.invalidated', { id, reason: 'decision digest mismatch', decidedBy });
        return c.json({ error: 'approval digest mismatch — approval invalidated', code: 'approval/digest-mismatch' }, 409);
      }
    }
    const context = approvalContextMap().get(id) ?? null;
    const scopeName = String(row.scope ?? '').trim().toLowerCase();
    const invalidate = (code, message) => {
      db.prepare("UPDATE approvals SET status = 'invalidated' WHERE id = ? AND status = 'pending'").run(id);
      approvalAudit('approval.invalidated', { id, reason: code, decidedBy });
      return c.json({ error: message, code }, 409);
    };
    // The request-time context also pins the payload digest it was shown with.
    if (context && typeof context.digest === 'string' && context.digest !== row.payload_hash) {
      return invalidate('approval/digest-mismatch', 'the recorded request digest no longer matches the approval payload hash — approval invalidated');
    }
    if (AUTHZ_APPROVAL_STEP_SCOPES.has(scopeName)) {
      const drift = approvalStateDrift(row, context);
      if (drift) return invalidate(drift.code, drift.message);
      const binding = context.binding;
      for (const [field, expected, code] of [
        ['goalId', binding.goalId, 'approval/goal-mismatch'],
        ['revision', binding.revision, 'approval/revision-mismatch'],
        ['criterionHash', binding.criterionHash, 'approval/criterion-mismatch'],
      ]) {
        if (input[field] !== undefined && input[field] !== expected) {
          return invalidate(code, `${field} does not match the binding captured at request time — approval invalidated`);
        }
      }
      if (input.stepId !== undefined && String(input.stepId) !== String(row.scope_id)) {
        return invalidate('approval/criterion-mismatch', 'stepId does not match the exact criterion — approval invalidated');
      }
    }
    // A caller-named operation/task or expiry must match the requested row.
    for (const field of ['kind', 'operation', 'taskId', 'task']) {
      if (input[field] !== undefined && String(input[field]) !== String(row.kind)) {
        return invalidate('approval/operation-mismatch', `${field} does not match the approval operation — approval invalidated`);
      }
    }
    if (input.expiresAt !== undefined && String(input.expiresAt) !== String(row.expires_at)) {
      return invalidate('approval/expires-mismatch', 'expiresAt does not match the approval expiry — approval invalidated');
    }
    try {
      const serviceDecision = decision === 'request_changes' ? 'rejected' : decision;
      const result = approvals.decide(id, { decision: serviceDecision, decidedBy, payload: input.payload });
      if (decision === 'request_changes') {
        approvalAudit('approval.request_changes', { id, decidedBy, reason, digest: row.payload_hash });
        return c.json({ ...result, decision: 'request_changes', reason });
      }
      if (reason) approvalAudit('approval.decision_note', { id, decidedBy, decision, reason });
      return c.json({ ...result, decision, ...(reason ? { reason } : {}) });
    } catch (err) {
      const message = String(err?.message ?? 'approval decision failed');
      const final = message.includes('decisions are final');
      const tamper = message.includes('tamper');
      const expired = /expired/i.test(message);
      return c.json({
        error: message,
        code: tamper ? 'approval/payload-mismatch' : expired ? 'approval/expired'
          : final ? 'approval/already-decided' : 'approval/invalid',
      }, final ? 409 : 400);
    }
  });

  // --- Command Center initiatives (spec §100). Every submission passes the
  // classification guard BEFORE anything is stored (§135). ---
  app.post('/api/v1/initiatives', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.promptText?.trim()) return c.json({ error: 'a prompt is required' }, 400);
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const guard = guardAiRequest({ payload: body.promptText, channel: 'local_model', contentClassifier: classifyContent });
    if (guard.decision === 'deny') {
      return c.json({ error: `submission blocked: ${guard.reason}`, dataClass: guard.dataClass }, 422);
    }
    const project = scope.project;
    const id = `wi_${randomUUID().slice(0, 8)}`;
    db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
                VALUES (?,?,?,?,?,?,?,'backlog',?)`).run(
      id, project.id, 'initiative',
      body.title ?? body.promptText.slice(0, 80),
      body.promptText,
      JSON.stringify({ promptDoc: body.promptDoc ?? null, dataClass: guard.dataClass, flowDecision: guard.decision }),
      ['low', 'medium', 'high', 'critical'].includes(body.priority) ? body.priority : 'medium',
      guard.dataClass.toLowerCase());
    // Link any pre-uploaded attachments to the new initiative (§103).
    if (Array.isArray(body.attachmentIds)) {
      const link = db.prepare('UPDATE attachments SET initiative_id = ? WHERE id = ? AND project_id = ?');
      for (const aid of body.attachmentIds) if (typeof aid === 'string') link.run(id, aid, project.id);
    }
    return c.json({ id, stage: 'backlog', dataClass: guard.dataClass, projectId: project.id }, 201);
  });

  app.get('/api/v1/initiatives', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const projectId = scope.projectId;
    const rows = db.prepare(`SELECT id, title, stage, priority, created_at FROM work_items WHERE kind = 'initiative' AND project_id = ? ORDER BY created_at DESC LIMIT 50`).all(projectId);
    const att = db.prepare('SELECT id, filename, mime, size_bytes FROM attachments WHERE initiative_id = ? ORDER BY created_at');
    return c.json({ projectId, initiatives: rows.map((r) => ({ ...r, attachments: att.all(r.id) })) });
  });

  // --- Prompt attachments (spec §103): any file type. Bytes on disk under
  // data/attachments/, indexed with sha256 in the canonical store. ---
  const ATTACH_DIR = join(effectiveDataDir, 'attachments');
  mkdirSync(ATTACH_DIR, { recursive: true });
  const MAX_ATTACHMENT = 25 * 1024 * 1024; // 25 MiB per file

  app.post('/api/v1/attachments', async (c) => {
    const form = await c.req.parseBody().catch(() => null);
    const file = form?.file;
    if (!file || typeof file.arrayBuffer !== 'function') return c.json({ error: 'a file field named "file" is required' }, 400);
    const projectId = typeof form?.projectId === 'string' ? form.projectId : c.req.query('projectId');
    if (!projectId) return c.json({ error: 'projectId is required for attachment ownership' }, 400);
    // V6.4 A05: the multipart projectId is authorized before any bytes hit disk
    // (the route gate could not read the form body; it only verified the session).
    const authContext = c.get('authContext') ?? null;
    if (authContext) {
      const denied = authzRequire(c, authContext, { type: 'project', id: projectId, action: 'write' });
      if (denied) return denied;
    }
    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
    if (!project) return c.json({ error: 'project not found' }, 404);
    const buf = Buffer.from(await file.arrayBuffer());
    if (buf.length === 0) return c.json({ error: 'empty file' }, 400);
    if (buf.length > MAX_ATTACHMENT) return c.json({ error: 'file exceeds the 25 MiB limit' }, 413);
    const id = `at_${randomUUID().slice(0, 8)}`;
    const safeName = String(file.name ?? 'file').replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const relPath = join('attachments', `${id}_${safeName}`);
    writeFileSync(join(effectiveDataDir, relPath), buf);
    const mime = typeof file.type === 'string' && file.type ? file.type : 'application/octet-stream';
    db.prepare(`INSERT INTO attachments (id, project_id, initiative_id, filename, mime, size_bytes, sha256, path)
                VALUES (?,?,NULL,?,?,?,?,?)`).run(id, project.id, safeName, mime, buf.length, sha256, relPath);
    return c.json({ id, filename: safeName, mime, sizeBytes: buf.length, sha256, projectId: project.id }, 201);
  });

  app.get('/api/v1/attachments/:id/file', (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'projectId is required for attachment ownership' }, 400);
    const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(c.req.param('id'));
    if (!row || row.project_id !== projectId) return c.json({ error: 'attachment not found' }, 404);
    const abs = join(effectiveDataDir, row.path);
    if (!existsSync(abs)) return c.json({ error: 'file bytes missing on disk' }, 410);
    return new Response(readFileSync(abs), {
      headers: { 'content-type': row.mime, 'content-disposition': `inline; filename="${row.filename.replace(/"/g, '')}"` },
    });
  });

  // --- Prompt Center: durable, cancellable, explicit-context executions. ----
  // There is no process-local queue. prompt_runs rows are claimed by
  // DurablePromptScheduler with leases/heartbeats; every run binds an immutable
  // execution context to an explicitly named project (never the UI's active
  // navigation state).
  const readSteps = (id) => JSON.parse(db.prepare('SELECT steps_json FROM prompt_runs WHERE id = ?').get(id)?.steps_json ?? '[]');
  const pushStep = (id, label, detail = '') => {
    const steps = readSteps(id);
    steps.push({ ts: new Date().toISOString(), label, detail });
    db.prepare('UPDATE prompt_runs SET steps_json = ?, updated_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\') WHERE id = ?').run(JSON.stringify(steps), id);
    // V7 B4: only real progress steps (completed tool results, verification
    // milestones, provider completion, delivered answers) advance the
    // watchdog's progress counter. The hook is observational only and can
    // never break the prompt action log.
    try { v7Runtime?.notePromptStep?.(id, label, detail); } catch { /* observation is advisory */ }
  };

  const moveWorkItem = (runId, wiId, to, evidence) => {
    try {
      const cur = db.prepare('SELECT stage FROM work_items WHERE id = ?').get(wiId);
      if (!cur || cur.stage === to) return;
      if (['done', 'cancelled', 'failed', 'rolled_back'].includes(cur.stage)) return;
      // V6.4 A09: the work-item transition is attributed to the prompt's
      // DB-derived initiating principal (legacy owner for unconfigured runs).
      let actor = 'shall-runtime';
      try {
        const ctx = JSON.parse(db.prepare('SELECT context_json FROM prompt_runs WHERE id = ?').get(runId)?.context_json ?? 'null');
        if (ctx && typeof ctx.initiatingUserId === 'string' && ctx.initiatingUserId) actor = ctx.initiatingUserId;
      } catch { /* keep the system actor for legacy contexts */ }
      workflow.transition(wiId, { to, evidence, actor });
      pushStep(runId, 'Workflow', `${cur.stage} → ${to}`);
    } catch (error) {
      pushStep(runId, 'Workflow note', `${to} not applied: ${error.message}`);
    }
  };

  const pickConversationModel = () => db.prepare(`
    SELECT m.id, m.identifier, m.provider_id, s.total
    FROM models m
    LEFT JOIN model_scores s ON s.model_id = m.id
      AND s.scored_at = (SELECT MAX(scored_at) FROM model_scores WHERE model_id = m.id)
    WHERE m.source = 'ollama' AND m.lifecycle IN ('qualified','active')
    ORDER BY COALESCE(s.total, -1) DESC, m.identifier LIMIT 1`).get() ?? null;

  // Approved, scope-resolved owner memory is injected into local
  // conversational and local-coding model context only. The original prompt
  // text and traceability records stay unchanged.
  const memoryContextForProject = (projectId) => {
    try {
      const items = memory.resolve({ projectId }).slice(0, 40);
      if (!items.length) return null;
      const lines = items.map((m) => `- [${m.scope}] ${m.title}: ${String(m.content).slice(0, 1000)}`);
      return {
        count: items.length,
        text: `\n\nApproved owner memory for this authorized project (apply unless it conflicts with the current explicit owner instruction):\n${lines.join('\n')}`.slice(0, 12000),
      };
    } catch { return null; }
  };

  // V7 C3: approved Context Manager entries are injected into the real prompt
  // execution context for the run's immutable project/workspace and the actual
  // provider destination. Scope and destination are server-derived (never from
  // the prompt body); the persisted state is read with the same digest check
  // as the owner routes. Retrieval is fail-safe: any error, policy denial or
  // tampered state yields zero injected context and the prompt proceeds.
  // The block itself is explicitly non-authoritative data; metadata_json gets
  // only ids/revision/provenance/digest (no entry titles, content or topics).
  const preparePromptContext = ({ run, ctx, destination }) => {
    if (typeof destination !== 'string' || !destination) return null;
    try {
      const nowMs = Number(v7NowFn());
      if (!Number.isFinite(nowMs) || nowMs < 0) return null;
      const nowIso = new Date(nowMs).toISOString();
      const scope = promptContextScope(ctx, {
        initiatingUserId: ctx.initiatingUserId ?? null,
        ownerUserId: bootstrap.owner.id,
        promptRunId: run.id,
      });
      if (!scope) return null;
      const ownerInitiated = ctx.initiatingUserId === bootstrap.owner.id;
      const currentRequirements = promptCurrentRequirements(db, {
        promptRunId: run.id, projectId: ctx.projectId, nowIso, authorized: ownerInitiated,
      });
      const result = loadPromptContext(db, {
        scope,
        providerDestination: destination,
        currentRequirements,
        now: () => nowMs,
        canonicalOwnerId: ownerInitiated ? bootstrap.owner.id : null,
      });
      if (!result) return null;
      return buildPromptContext(result, {
        promptRunId: run.id,
        executionId: ctx.executionId,
        projectId: ctx.projectId,
        workspaceId: ctx.workspaceId,
        providerDestination: destination,
        nowIso,
      });
    } catch { return null; }
  };

  const recordPromptContext = (runId, metadata) => {
    try {
      const row = db.prepare('SELECT metadata_json FROM prompt_runs WHERE id = ?').get(runId);
      if (!row) return false;
      const meta = promptMeta(row);
      meta.contextInjection = metadata;
      const changed = db.prepare('UPDATE prompt_runs SET metadata_json = ?, updated_at = ? WHERE id = ?')
        .run(promptMetaJson(meta), new Date().toISOString(), runId);
      return Number(changed?.changes ?? 0) === 1;
    } catch { return false; }
  };

  async function defaultChatModel({ model, messages, signal }) {
    const run = async () => {
      const timeout = AbortSignal.timeout(180_000);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const res = await fetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: combined,
        body: JSON.stringify({ model, messages, stream: false, options: { num_ctx: 16_384, temperature: 0.2 } }),
      });
      if (!res.ok) throw new Error(`local chat HTTP ${res.status}`);
      const body = await res.json();
      return body.message?.content ?? body.response ?? '';
    };
    // V6.4 §O02: opt-in ownership marker + busy tracking for Shall's own
    // Ollama requests. The adapter is null unless the release env flags are on.
    return modelRelease && typeof modelRelease.withModelUse === 'function'
      ? modelRelease.withModelUse(model, run)
      : run();
  }
  const chatModelCall = codingModelCall ? async (args) => codingModelCall({ ...args, chat: true }) : defaultChatModel;

  const rolePolicy = (projectId) => {
    const keys = [`project.default_role:${projectId}`, 'default_role', 'engineering.default_role'];
    for (const key of keys) {
      try {
        const v = workforce.getSetting(key);
        if (typeof v === 'string' && v) return v;
        if (v && typeof v.role === 'string') return v.role;
      } catch { /* unset setting */ }
    }
    return null;
  };

  const checkpointForAgent = (run, ctx, wiId, decision, result) => {
    const model = decision.capacity.modelId
      ? db.prepare('SELECT id, provider_id FROM models WHERE id = ?').get(decision.capacity.modelId) : null;
    const cpStatus = result.status === 'verified' ? 'verified' : result.status === 'implemented_unverified' ? 'implemented_unverified' : result.status === 'cancelled' ? 'cancelled' : 'failed';
    db.prepare(`INSERT INTO checkpoints (id, work_item_id, agent_id, provider_id, model_id, device_id, context_version, status, milestone,
                  git_rev, branch, worktree, changed_files_json, summary_json)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      `cp_${randomUUID().slice(0, 8)}`, wiId, ctx.agentId, model?.provider_id ?? null, model?.id ?? decision.capacity.modelId ?? null,
      decision.capacity.deviceId ?? null, ctx.contextHash, cpStatus, 'controlled local coding agent',
      result.gitRev ?? null, result.branch ?? null, result.directory ?? null, JSON.stringify(result.changedFiles ?? []),
      JSON.stringify({
        executionId: ctx.executionId, contextId: ctx.contextHash, projectId: ctx.projectId,
        repositoryId: ctx.repositoryId, worktreeId: ctx.worktreeId, summary: result.summary ?? null,
        iterations: result.iterations, toolCalls: result.toolCalls, verification: result.verification,
        changed: result.changed, diffHash: result.diffHash, diffExcerpt: result.diffExcerpt?.slice(0, 20_000),
        reason: result.reason ?? null, status: result.status,
      }),
    );
  };

  async function runPromptRun(run, workerCtx = {}) {
    const { signal } = workerCtx;
    let wiId = null; let permissionAbort = null;
    /**
     * Worker outcome. The scheduler owns prompt_runs finalization so a late
     * success can never overwrite an owner cancellation.
     */
    async function work() {
      const cancelled = () => signal.aborted;
      const ctx = JSON.parse(run.context_json ?? 'null');
      if (!ctx || ctx.projectId !== run.project_id) throw new Error('run has no valid immutable execution context');
      // V6.4 A09: re-derive — never snapshot — the initiating principal's
      // authority at claim time. A shared grant that was revoked/expired (or a
      // principal that lost the role) blocks the run before any work item,
      // checkpoint, provider or shell side effect. Legacy owner runs keep the
      // owner membership path unchanged.
      const runInitiatorId = typeof ctx.initiatingUserId === 'string' && ctx.initiatingUserId
        ? ctx.initiatingUserId : GOAL_ACTOR;
      // V6.4 A09 env: only the verified instance owner (and the auth-unconfigured
      // legacy runtime, whose initiator is the bootstrap owner) inherits the
      // host process environment. Shared/non-owner runs get an isolated one.
      const executionEnvironmentMode = runInitiatorId === bootstrap.owner.id ? 'legacy' : 'isolated';
      const initiatorAuthorization = principalExecutionBasis(runInitiatorId, run.project_id, run.mode);
      if (!initiatorAuthorization.allowed) {
        pushStep(run.id, 'Execution principal', `blocked: ${initiatorAuthorization.code}`);
        return {
          status: 'blocked',
          error: 'the initiating principal is no longer authorized to run in this project',
          code: initiatorAuthorization.code,
        };
      }
      // V6.5 local tools — the scheduler passes the persisted tool policy in
      // the worker execution context. Fall back to the row metadata so a direct
      // worker call cannot bypass it. Re-check at claim time: a plugin disabled
      // (or a workspace/project/agent scope drift) after enqueue blocks here
      // before any work item, model call or shell side effect.
      const toolPolicy = workerCtx && Object.prototype.hasOwnProperty.call(workerCtx, 'toolPolicy')
        ? workerCtx.toolPolicy
        : toolPolicyFromMetadata(promptMeta(run));
      if (!toolPolicy || typeof toolPolicy !== 'object' || typeof toolPolicy.enforced !== 'boolean' || toolPolicy.valid === false) {
        pushStep(run.id, 'Tools', 'blocked: tools/invalid-selection — the persisted tool selection is not valid');
        return { status: 'blocked', error: 'this prompt has an invalid tool selection (tools/invalid-selection)', code: 'tools/invalid-selection' };
      }
      if (toolPolicy.enforced === true) {
        const projectScope = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(run.project_id);
        const currentTools = validateToolSelection(
          { allowedTools: toolPolicy.allowedTools, restrictions: toolPolicy.restrictions },
          {
            enabledTools: enabledPluginTools(),
            workspaceId: projectScope?.workspace_id ?? null,
            projectId: run.project_id,
            agentId: run.requested_role ?? null,
          },
        );
        if (!currentTools.ok) {
          pushStep(run.id, 'Tools', `blocked: ${currentTools.code} — ${currentTools.error}`.slice(0, 1000));
          return { status: 'blocked', error: `${currentTools.error} (${currentTools.code})`, code: currentTools.code };
        }
        pushStep(run.id, 'Tools', `allow-list enforced at claim: ${describeToolPolicy(toolPolicy)}`.slice(0, 1000));
      }
      const promptMode = run.permission_mode ?? 'auto';
      permissions.resolvePromptPermission({ projectId: run.project_id, userId: runInitiatorId, permissionMode: promptMode, permissionGrantId: run.permission_grant_id ?? null });
      let manualApprovedOnce = false;
      if (promptMode === 'manual' && ['execute','autonomous'].includes(run.mode)) {
        try { permissions.claimManualProposal({ id: run.manual_proposal_id, promptId: run.id, userId: runInitiatorId, projectId: run.project_id }); manualApprovedOnce = true; pushStep(run.id, 'Manual approval consumed', 'one-shot owner approval for this run'); }
        catch (error) { return { status: 'blocked', error: error.message, code: error.code ?? 'permission/manual-approval-required' }; }
      }
      let runSignal = signal;
      if (promptMode === 'full_admin' && run.permission_grant_id) {
        permissionAbort = new AbortController(); let set = activePermissionAborts.get(run.permission_grant_id); if (!set) { set = new Set(); activePermissionAborts.set(run.permission_grant_id, set); } set.add(permissionAbort);
        runSignal = typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, permissionAbort.signal]) : signal;
      }
      const permissionRevoked = () => Boolean(permissionAbort?.signal.aborted);
      const revokedResult = () => { pushStep(run.id, 'Permission revoked in flight', 'Full Admin Access grant revoked; no further operations are permitted'); if (wiId) moveWorkItem(run.id, wiId, 'blocked', 'Full Admin Access grant revoked during execution'); return { status: 'blocked', error: 'Full Admin Access grant was revoked during execution; further operations stopped.', code: 'permission/grant-revoked-in-flight' }; };
      pushStep(run.id, 'Prompt received', `${run.prompt_text.length} chars · priority ${run.priority} · mode ${run.mode} · permission ${promptMode}${manualApprovedOnce ? ' · approved once' : ''}`);
      pushStep(run.id, 'Context', `project ${ctx.projectId} · repository ${ctx.repositoryId ?? 'none'} · execution ${ctx.executionId}`);

      const guard = guardAiRequest({ payload: run.prompt_text, channel: 'local_model', contentClassifier: classifyContent });
      pushStep(run.id, 'Classification', `${guard.dataClass} · ${guard.decision === 'deny' ? 'blocked: ' + guard.reason : 'allowed'}`);
      if (guard.decision === 'deny') return { status: 'blocked', error: guard.reason };
      if (cancelled()) return { status: 'cancelled', error: 'cancelled by owner' };

      // Conversational modes are answered without creating engineering work.
      if (run.mode !== 'execute' && run.mode !== 'autonomous') {
        let cap = {};
        try { cap = JSON.parse(run.capacity_json ?? '{}'); } catch { /* no capacity */ }
        const modelId = cap.modelIdentifier;
        if (!modelId) return { status: 'waiting', error: 'No local conversational model is available; this mode does not escalate to a metered API.' };
        const explicitSelection = Boolean(run.requested_model_id) || cap.explicit === true;
        let candidates = [{ modelId: cap.modelId, identifier: modelId }];
        if (!explicitSelection) {
          const eligible = db.prepare(`SELECT m.id, m.identifier FROM models m LEFT JOIN model_scores s ON s.model_id = m.id AND s.scored_at = (SELECT MAX(scored_at) FROM model_scores WHERE model_id = m.id) WHERE m.source = 'ollama' AND m.lifecycle IN ('qualified','active') ORDER BY COALESCE(s.total, -1) DESC, m.identifier`).all();
          if (eligible.length) candidates = eligible.map((m) => ({ modelId: m.id, identifier: m.identifier }));
        }
        const approvedMemory = memoryContextForProject(run.project_id);
        if (approvedMemory) pushStep(run.id, 'Memory', `${approvedMemory.count} approved scoped memory item(s) applied to local model context`);
        const promptContext = preparePromptContext({ run, ctx, destination: PROMPT_CONTEXT_LOCAL_DESTINATION });
        const promptContextText = promptContext && recordPromptContext(run.id, promptContext.metadata)
          ? promptContext.text : '';
        if (promptContextText) {
          pushStep(run.id, 'Context Manager', `${promptContext.metadata.entryCount} approved context item(s) injected as non-authoritative data · revision ${promptContext.metadata.revision}`);
        }
        const messages = [
          { role: 'system', content: 'You are Shall Control Center, a local-first engineering assistant. Answer clearly and concisely. This is conversation mode: do not claim to have changed files or executed commands.' + (approvedMemory?.text ?? '') + promptContextText },
          { role: 'user', content: `Mode: ${run.mode}\n\n${run.prompt_text}` },
        ];
        const started = Date.now(); let lastError = null;
        for (let i = 0; i < candidates.length; i++) {
          const candidate = candidates[i]; if (cancelled()) return { status: 'cancelled', error: 'cancelled by owner' };
          if (i > 0) pushStep(run.id, 'Automatic routing fallback', `attempting "${candidate.identifier}" after "${candidates[i - 1].identifier}" failed; still local-only, no paid fallback`);
          pushStep(run.id, 'Dispatch', `local conversational model "${candidate.identifier}" via Ollama chat (read-only)`);
          try {
            const out = await chatModelCall({ model: candidate.identifier, messages, signal: runSignal, contextWindow: 16_384 });
            if (permissionRevoked()) return revokedResult();
            if (cancelled()) return { status: 'cancelled', error: 'cancelled by owner' };
            if (out == null || String(out).trim() === '') throw new Error('model returned an empty response');
            pushStep(run.id, 'Answered', `${(Date.now() - started) / 1000}s · ${String(out).length} chars · no work item created`);
            return { status: 'completed', output: String(out).slice(0, 40_000), model: candidate.identifier };
          } catch (error) {
            if (permissionRevoked()) return revokedResult();
            if (signal.aborted) throw error; lastError = error;
            pushStep(run.id, 'Model attempt failed', `${candidate.identifier}: ${error.message}`);
            if (explicitSelection) return { status: 'failed', error: `Selected model "${candidate.identifier}" failed: ${error.message}. Automatic fallback is disabled for explicit model selection.` };
          }
        }
        return { status: 'waiting', error: `No eligible local conversational model succeeded; no paid fallback was attempted. Last error: ${lastError?.message ?? 'unknown'}` };
      }

      // Execution mode: explicit project only; create one durable work item with
      // acceptance criteria and bind it to the run.
      const criteria = [
        'Implement the requested change inside the authorized working directory',
        'Provide task-specific verification evidence (tests, build, lint or typecheck)',
        'Preserve unrelated user changes and project boundaries',
      ];
      // Crash recovery is idempotent: a retried run reuses the work item it
      // already created instead of creating a second one.
      const existingItem = run.work_item_id
        ? db.prepare('SELECT id, project_id, stage FROM work_items WHERE id = ?').get(run.work_item_id) : null;
      if (existingItem && existingItem.project_id === run.project_id) {
        wiId = existingItem.id;
        pushStep(run.id, 'Work item resumed', `${wiId} · attempt ${run.attempts}`);
      } else {
        wiId = `wi_${randomUUID().slice(0, 8)}`;
        db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
                    VALUES (?,?,?,?,?,?,?,'backlog',?)`).run(
          wiId, run.project_id, 'initiative', run.prompt_text.slice(0, 80), run.prompt_text,
          JSON.stringify(criteria), run.priority, guard.dataClass.toLowerCase(),
        );
        db.prepare('UPDATE prompt_runs SET work_item_id = ? WHERE id = ?').run(wiId, run.id);
        db.prepare('UPDATE attachments SET initiative_id = ? WHERE prompt_run_id = ? AND project_id = ?').run(wiId, run.id, run.project_id);
        collab.publish({ type: 'TASK_CREATED', projectId: run.project_id, workItemId: wiId, actorKind: 'human', payload: { title: run.prompt_text.slice(0, 80), executionId: ctx.executionId } });
        pushStep(run.id, 'Work item created', `${wiId} · ${criteria.length} acceptance criteria`);
      }

      // If a previous attempt already committed evidence for this immutable
      // execution context, resume from that checkpoint — never replay edits.
      const prior = db.prepare(`SELECT * FROM checkpoints WHERE work_item_id = ? AND context_version = ?
                                ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(wiId, ctx.contextHash);
      if (prior) {
        let summary = {};
        try { summary = JSON.parse(prior.summary_json || '{}'); } catch { /* legacy checkpoint */ }
        const priorModelRow = prior.model_id ? db.prepare('SELECT identifier FROM models WHERE id = ?').get(prior.model_id) : null;
        const priorModel = priorModelRow?.identifier ?? prior.model_id ?? null;
        const priorProvider = prior.provider_id ? db.prepare('SELECT kind FROM providers WHERE id = ?').get(prior.provider_id)?.kind ?? null : null;
        pushStep(run.id, 'Checkpoint resumed', `${prior.status} · no duplicate work performed`);
        if (prior.status === 'verified') return { status: 'completed', output: summary.summary ?? 'Verified implementation checkpoint resumed.', model: priorModel };
        if (prior.status === 'implemented_unverified') return { status: 'waiting', output: summary.summary ?? null, model: priorModel, error: 'Checkpoint resumed: implementation produced but not verified.' };
        if (prior.status === 'unverified') {
          if (summary.git?.changedFiles?.length) return { status: 'waiting', output: summary.outputExcerpt ?? null, provider: priorProvider, error: 'Checkpoint resumed: provider diff awaits tests and review.' };
          return { status: 'blocked', output: summary.outputExcerpt ?? null, provider: priorProvider, error: 'Checkpoint resumed: provider produced no repository change.' };
        }
        if (prior.status === 'cancelled') return { status: 'cancelled', error: 'cancelled by owner', model: priorModel, provider: priorProvider };
        return { status: 'failed', output: summary.summary ?? summary.outputExcerpt ?? null, model: priorModel, provider: priorProvider, error: summary.reason ?? summary.error ?? 'prior execution checkpoint failed' };
      }

      let selected;
      try {
        selected = selectRoleForTask(db, wiId, {
          requestedRole: run.requested_role || undefined,
          agentId: ctx.agentId || undefined,
          projectPolicyRole: rolePolicy(run.project_id),
        });
      } catch (error) {
        moveWorkItem(run.id, wiId, 'blocked', `Role selection failed: ${error.message}`);
        return { status: 'blocked', error: error.message };
      }
      db.prepare('UPDATE prompt_runs SET role = ? WHERE id = ?').run(selected.role, run.id);
      pushStep(run.id, 'Role selected', `${selected.role} · ${selected.source} · ${selected.rationale.join('; ')}`);

      let decision = routeForRole(db, wiId, selected.role, {});
      if (decision.decision !== 'waiting' && run.requested_model_id) {
        const explicitModel = db.prepare("SELECT id, identifier, source, lifecycle FROM models WHERE id = ? AND source = 'ollama' AND lifecycle IN ('qualified','active')").get(run.requested_model_id);
        if (!explicitModel) return { status: 'blocked', error: 'The selected model is no longer available or eligible; no automatic substitution was made. Choose AUTO and resubmit.' };
        decision = { ...decision, decision: 'route_local_model', capacity: { type: 'local_model', identifier: explicitModel.identifier, modelId: explicitModel.id, deviceId: null, score: null, explicit: true }, rationale: [...decision.rationale, `explicit owner model selection "${explicitModel.identifier}" honored; no automatic substitution`] };
        pushStep(run.id, 'Explicit model', `${explicitModel.identifier} · selected by owner`);
      }
      db.prepare('UPDATE prompt_runs SET capacity_json = ? WHERE id = ?').run(JSON.stringify(decision.capacity), run.id);
      for (const line of decision.rationale) pushStep(run.id, 'Routing', line);
      if (decision.decision === 'waiting') {
        collab.publish({ type: 'AGENT_BLOCKED', projectId: run.project_id, workItemId: wiId, actorKind: 'system', payload: { reason: 'no eligible capacity' } });
        moveWorkItem(run.id, wiId, 'waiting_for_authorized_execution_capacity', 'No eligible execution capacity after mandatory routing gates');
        return { status: 'waiting', error: 'No eligible execution capacity — connect a provider (Integrations tab) or start a local model (Models tab).', capacity: decision.capacity };
      }

      let target;
      try {
        target = resolveExecutionDirectory(db, ctx);
      } catch (error) {
        if (!(error instanceof ExecutionContextError)) throw error;
        moveWorkItem(run.id, wiId, 'blocked', `Execution directory rejected: ${error.message}`);
        return { status: 'blocked', error: error.message, code: error.code };
      }
      moveWorkItem(run.id, wiId, 'in_progress', `Execution ${ctx.executionId} authorized in ${target.directory} (branch ${target.branch ?? 'unknown'})`);
      pushStep(run.id, 'Directory authorized', target.directory);
      if (cancelled()) return { status: 'cancelled', error: 'cancelled by owner' };

      const assertPermissionStillValid = () => { if (promptMode === 'full_admin') permissions.resolvePromptPermission({ projectId: run.project_id, userId: runInitiatorId, permissionMode: promptMode, permissionGrantId: run.permission_grant_id ?? null }); };
      assertPermissionStillValid();
      // V7 C3: inject approved Context Manager entries for the destination
      // that the routing decision above actually selected. Local coding gets
      // the block appended to its task; provider CLI builds its prompt from
      // work_items.description, so that description is replaced with the
      // original prompt plus the same labelled data block before dispatch.
      // Provider CLI destinations are `provider_cli:<kind>`: the default
      // local-only project policy denies them, yielding zero context.
      let promptContextText = '';
      const selectedDestination = promptContextDestination(decision.capacity);
      if (selectedDestination) {
        const promptContext = preparePromptContext({ run, ctx, destination: selectedDestination });
        if (promptContext) {
          if (decision.capacity.type === 'provider_cli') {
            let resetDescription = false;
            try {
              const updated = db.prepare('UPDATE work_items SET description = ? WHERE id = ? AND project_id = ?')
                .run(run.prompt_text + promptContext.text, wiId, run.project_id);
              const placed = Number(updated?.changes ?? 0) === 1;
              if (placed && recordPromptContext(run.id, promptContext.metadata)) promptContextText = promptContext.text;
              else if (placed) resetDescription = true;
            } catch { resetDescription = true; }
            if (resetDescription) {
              try { db.prepare('UPDATE work_items SET description = ? WHERE id = ? AND project_id = ?').run(run.prompt_text, wiId, run.project_id); } catch { /* best effort */ }
            }
          } else if (recordPromptContext(run.id, promptContext.metadata)) {
            promptContextText = promptContext.text;
          }
          if (promptContextText) {
            pushStep(run.id, 'Context Manager', `${promptContext.metadata.entryCount} approved context item(s) injected as non-authoritative data · destination ${selectedDestination} · revision ${promptContext.metadata.revision}`);
          }
        }
      }
      if (decision.capacity.type === 'provider_cli') {
        const kind = decision.capacity.kind;
        pushStep(run.id, 'Dispatch', `provider CLI "${kind}" (subscription, unattended-eligible)`);
        collab.publish({ type: 'TASK_STARTED', projectId: run.project_id, workItemId: wiId, actorKind: 'agent', payload: { provider: kind, executionId: ctx.executionId } });
        const result = await executor.dispatch({
          workItemId: wiId, provider: kind, category: 'B', channel: 'subscription_provider', context: ctx, signal: runSignal,
          environmentMode: executionEnvironmentMode,
          progress: (label, detail) => pushStep(run.id, `Provider ${label}`, detail),
        });
        if (permissionRevoked()) return revokedResult();
        if (result.status === 'cancelled') { moveWorkItem(run.id, wiId, 'cancelled', 'Cancelled by owner during provider execution'); return { status: 'cancelled', error: 'cancelled by owner', provider: kind }; }
        if (result.status === 'completed') {
          pushStep(run.id, 'Provider exited zero', `${(result.durationMs / 1000).toFixed(1)}s · unverified · ${result.git?.changedFiles?.length ?? 0} changed file(s)`);
          if (result.git?.changedFiles?.length) {
            moveWorkItem(run.id, wiId, 'code_review', `Provider produced a diff (${result.git.diffHash.slice(0, 12)}); tests and review not yet verified`);
            collab.publish({ type: 'AGENT_BLOCKED', projectId: run.project_id, workItemId: wiId, actorKind: 'system', payload: { reason: 'awaiting task-specific verification after provider run' } });
            return { status: 'waiting', output: result.outputExcerpt, provider: kind, error: 'Provider run produced a diff, but a zero exit is not completion. Tests and review are still required.' };
          }
          moveWorkItem(run.id, wiId, 'blocked', 'Provider exited zero without a repository change; completion refused');
          return { status: 'blocked', output: result.outputExcerpt, provider: kind, error: 'Provider exited zero without producing a repository change.' };
        }
        if (result.status === 'blocked' || result.status.startsWith('waiting')) {
          moveWorkItem(run.id, wiId, result.status.startsWith('waiting') ? 'waiting_for_authorized_execution_capacity' : 'blocked', result.reason ?? 'Dispatch blocked');
          return { status: result.status.startsWith('waiting') ? 'waiting' : 'blocked', error: result.reason, provider: kind };
        }
        moveWorkItem(run.id, wiId, 'failed', `Provider dispatch failed: ${result.reason ?? 'exit ' + result.exitCode}`);
        return { status: 'failed', output: result.outputExcerpt, error: result.reason ?? `exit ${result.exitCode}`, provider: kind };
      }

      const modelId = decision.capacity.identifier;
      pushStep(run.id, 'Dispatch', `controlled local coding agent · model "${modelId}" · on-device`);
      collab.publish({ type: 'TASK_STARTED', projectId: run.project_id, workItemId: wiId, actorKind: 'agent', payload: { model: modelId, executionId: ctx.executionId, role: selected.role } });
      const modelCall = codingModelCall
        ? async (args) => { assertPermissionStillValid(); return codingModelCall({ model: modelId, ...args }); }
        : async (args) => {
          assertPermissionStillValid();
          const run = () => ollamaCodingModel({ model: modelId, ...args });
          return modelRelease && typeof modelRelease.withModelUse === 'function'
            ? modelRelease.withModelUse(modelId, run)
            : run();
        };
      const agent = codingAgentOverride ?? new LocalCodingAgent({ modelCall });
      const executionEnvironment = buildExecutionEnvironment(ctx, {
        mode: executionEnvironmentMode,
        tempRoot: join(runtimeDataDir, 'execution-env'),
      });
      ensureExecutionEnvironment(executionEnvironment);
      const approvedMemory = memoryContextForProject(run.project_id);
      if (approvedMemory) pushStep(run.id, 'Memory', `${approvedMemory.count} approved scoped memory item(s) applied to local coding context`);
      const agentResult = await agent.run({
        task: run.prompt_text + (approvedMemory?.text ?? '') + promptContextText, directory: target.directory, signal: runSignal,
        verification: { requiredChange: true },
        limits: ctx.executionPolicy ?? {},
        environment: executionEnvironment,
        onEvent: (event) => {
          if (cancelled()) return;
          if (event.type === 'model_turn') pushStep(run.id, 'Agent turn', `${event.iteration}`);
          else if (event.type === 'tool_result') pushStep(run.id, `Tool ${event.tool}`, event.ok ? 'ok' : `error: ${event.error}`);
          else if (event.type === 'finish_refused') pushStep(run.id, 'Finish refused', event.reason);
          else if (event.type === 'verification_started') pushStep(run.id, 'Verification', event.argv.join(' '));
          else if (event.type === 'verification_finished') pushStep(run.id, 'Verification result', `exit ${event.exitCode}`);
        },
      });
      if (permissionRevoked()) return revokedResult();
      checkpointForAgent(run, ctx, wiId, decision, agentResult);
      const printable = agentResult.summary ?? (agentResult.changedFiles?.length ? `Changed: ${agentResult.changedFiles.join(', ')}` : 'No summary returned');
      if (agentResult.status === 'cancelled' || cancelled()) {
        moveWorkItem(run.id, wiId, 'cancelled', 'Cancelled by owner during local coding-agent execution');
        return { status: 'cancelled', error: 'cancelled by owner', model: modelId, output: printable };
      }
      if (agentResult.status === 'verified') {
        moveWorkItem(run.id, wiId, 'testing', { verification: agentResult.verification, changedFiles: agentResult.changedFiles, contextHash: ctx.contextHash });
        pushStep(run.id, 'Verified implementation', `${agentResult.changedFiles.length} file(s) changed · ${agentResult.verification.command?.join(' ')} exited 0`);
        collab.publish({ type: 'AGENT_BLOCKED', projectId: run.project_id, workItemId: wiId, actorKind: 'system', payload: { reason: 'implementation verified by tests; independent review still required' } });
        return { status: 'completed', output: printable, model: modelId, capacity: decision.capacity };
      }
      if (agentResult.status === 'implemented_unverified') {
        moveWorkItem(run.id, wiId, 'code_review', { changedFiles: agentResult.changedFiles, contextHash: ctx.contextHash, verified: false });
        return { status: 'waiting', output: printable, model: modelId, error: 'A change was produced but no verification command passed. Review and tests are still required.', capacity: decision.capacity };
      }
      moveWorkItem(run.id, wiId, 'failed', `Local coding agent failed: ${agentResult.reason ?? 'verification did not pass'}`);
      return { status: 'failed', output: printable, model: modelId, error: agentResult.reason ?? (agentResult.verification?.exitCode != null ? `verification exited ${agentResult.verification.exitCode}` : 'coding agent failed'), capacity: decision.capacity };
    }

    try {
      return await work();
    } catch (error) {
      if (permissionAbort?.signal.aborted) { pushStep(run.id, 'Permission revoked in flight', 'Full Admin Access grant revoked; no further operations are permitted'); if (wiId) moveWorkItem(run.id, wiId, 'blocked', 'Full Admin Access grant revoked during execution'); return { status: 'blocked', error: 'Full Admin Access grant was revoked during execution; further operations stopped.', code: 'permission/grant-revoked-in-flight' }; }
      if (signal.aborted) {
        if (wiId) moveWorkItem(run.id, wiId, 'cancelled', 'Cancelled by owner');
        return { status: 'cancelled', error: 'cancelled by owner' };
      }
      pushStep(run.id, 'Error', error.message);
      if (String(error.code ?? '').startsWith('permission/')) { if (wiId) moveWorkItem(run.id, wiId, 'blocked', `Permission gate: ${error.message}`); return { status: 'blocked', error: error.message, code: error.code }; }
      if (wiId) moveWorkItem(run.id, wiId, 'failed', `Runtime error: ${error.message}`);
      return { status: 'failed', error: error.message };
    } finally {
      if (permissionAbort && run.permission_grant_id) { const set = activePermissionAborts.get(run.permission_grant_id); if (set) { set.delete(permissionAbort); if (set.size === 0) activePermissionAborts.delete(run.permission_grant_id); } }
    }
  }

  const resourceAwareEnvPolicy = process.env.SHALL_RESOURCE_AWARE === '1' ? {
    enabled: true,
    profile: process.env.SHALL_RESOURCE_PROFILE ?? 'balanced',
    sampler: ({ now, previousSample }) => sampleResources({
      now,
      previousSwapUsedBytes: previousSample?.swapUsedBytes ?? null,
    }),
  } : undefined;

  // V6.5 §O02 resource-profile wiring. Default OFF: only an explicit
  // SHALL_RESOURCE_PROFILE_AWARE=1 installs the pure resourceProfiles evaluator
  // as an additional concurrency ceiling on top of the policy above.
  //
  // Host facts: createHostResourceFacts() forwards sample-supplied power/
  // battery/thermal unchanged (the injected-sample test seam; no OS probe) and
  // otherwise runs the bounded, read-only macOS host probe. It supplies power/
  // battery/thermal (which sampleResources() leaves missing) plus cpu/load,
  // kernel memory pressure, swap and disk; unavailable facts stay omitted so
  // the evaluator fails safe. Creating the provider does not probe: only the
  // env-enabled profile gate asks it for facts (5 s TTL cache).
  const resourceProfileFlag = process.env.SHALL_RESOURCE_PROFILE_AWARE === '1';
  // V6.4 §O02 actual idle-model release consumer. DEFAULT OFF twice: the
  // resource-profile gate must be on AND SHALL_MODEL_RELEASE_ENABLED=1 must be
  // set explicitly. Ownership is an allow-list ("owner: shall" marker):
  // SHALL_MODEL_RELEASE_ALLOWLIST (comma-separated exact model ids) plus models
  // explicitly loaded/used through Shall's own Ollama paths. Running models not
  // in the allow-list stay owner:'unknown' and are never unloaded.
  const modelReleaseFlag = resourceProfileFlag && process.env.SHALL_MODEL_RELEASE_ENABLED === '1';
  // V7 C2 hardware idle-model release (default OFF) also needs the same
  // ownership facts ("owner: shall" allow-list markers). When it is the only
  // opt-in enabled, the adapter is created for its facts/clock only — the
  // resource-profile release callback below stays gated on modelReleaseFlag.
  const v7HardwareUnloadFlag = v7HardwareUnload === true;
  const modelReleaseWanted = modelReleaseFlag || v7HardwareUnloadFlag;
  const modelRelease = modelReleaseWanted && ollamaRuntime
    ? createModelReleaseAdapter({
      enabled: true,
      runtime: ollamaRuntime,
      clock: typeof schedulerOptions?.now === 'function' ? schedulerOptions.now : undefined,
      allowList: parseModelReleaseAllowList(process.env.SHALL_MODEL_RELEASE_ALLOWLIST ?? ''),
    })
    : null;
  if (modelRelease) modelRelease.start();

  const baseHostResourceFacts = resourceProfileFlag ? createHostResourceFacts() : undefined;
  const hostResourceFacts = baseHostResourceFacts
    ? (ctx = {}) => {
      const facts = baseHostResourceFacts(ctx);
      if (modelRelease && modelReleaseFlag) {
        const liveModels = modelRelease.loadedModelsFacts();
        if (liveModels.length > 0) {
          const merged = new Map();
          for (const item of Array.isArray(facts.loadedModels) ? facts.loadedModels : []) {
            if (item && typeof item === 'object' && typeof item.id === 'string') merged.set(item.id, item);
          }
          for (const item of liveModels) merged.set(item.id, item);
          facts.loadedModels = [...merged.values()];
        }
      }
      return facts;
    }
    : undefined;
  const resourceProfileAware = hostResourceFacts
    ? createResourceSchedulerProfile({
      dataDir: effectiveDataDir,
      profile: process.env.SHALL_RESOURCE_PROFILE ?? 'balanced',
      facts: hostResourceFacts,
    })
    : undefined;
  if (resourceProfileAware && modelRelease && modelReleaseFlag) {
    resourceProfileAware.releaseIdleModels = (ids, report, ctx) => modelRelease.release(ids, report, ctx);
  } else if (resourceProfileAware && modelReleaseFlag && !modelRelease) {
    resourceProfileAware.risks.push('SHALL_MODEL_RELEASE_ENABLED=1 but the Ollama runtime client is unavailable; idle-model release is disabled.');
  }

  // -------------------------------------------------------------------------
  // V6.5 §3/§4 — inline queue + Goal dispatch guard helpers.
  // V6.4 A09: the actor is the verified session principal when auth is
  // configured, else the legacy server-bound bootstrap owner. Workspace/project
  // come from validated DB rows. No request body field is trusted as identity,
  // ownership, workspace or project scope.
  // -------------------------------------------------------------------------
  const GOAL_ACTOR = bootstrap.owner.id;
  const goalActorFor = (c) => c?.get?.('authContext')?.principal?.userId ?? GOAL_ACTOR;
  const runActorId = (run) => {
    try {
      const parsed = JSON.parse(run?.context_json ?? 'null');
      if (parsed && typeof parsed.initiatingUserId === 'string' && parsed.initiatingUserId) return parsed.initiatingUserId;
    } catch { /* legacy context */ }
    return GOAL_ACTOR;
  };
  const QUEUE_UNDO_WINDOW_MS = Number.isFinite(queueUndoWindowMs) && queueUndoWindowMs >= 0 ? Math.floor(queueUndoWindowMs) : 60_000;
  const QUEUE_CANCEL_ACK_TIMEOUT_MS = Number.isFinite(queueCancelAckTimeoutMs) && queueCancelAckTimeoutMs > 0 ? Math.floor(queueCancelAckTimeoutMs) : 5_000;
  const QUEUE_COMMAND_PREFIX = 'v65q:';
  const QUEUE_GROOM_TS = '0000-01-01T00:00:00.000Z';
  const queueNowIso = () => new Date().toISOString();
  const queueSleep = (ms) => new Promise((resolve) => { const timer = setTimeout(resolve, ms); timer.unref?.(); });
  const parseJsonLoose = (raw, fallback) => { try { const value = JSON.parse(raw == null ? 'null' : raw); return value == null ? fallback : value; } catch { return fallback; } };
  const promptMeta = (row) => { const value = parseJsonLoose(row?.metadata_json, {}); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; };
  const promptMetaJson = (meta) => JSON.stringify(meta);
  // V6.5 local tools — truthful additive view of the persisted per-prompt tool
  // selection. null = legacy prompt with no recorded selection; `invalid:true`
  // = metadata is present but malformed (the worker claim blocks it).
  const promptToolSelectionView = (row) => {
    const read = readToolSelection(promptMeta(row));
    if (!read.present) return null;
    if (!read.selection) return { invalid: true, version: 1, mode: 'invalid', allowedTools: [], restrictions: null };
    return read.selection;
  };
  class QueueError extends Error {
    constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
  }
  const queueFail = (status, code, message, extra = {}) => { throw new QueueError(status, code, message, extra); };
  const queueErrorResponse = (c, error) => {
    if (error instanceof QueueError) return c.json({ error: error.message, code: error.code, ...error.extra }, error.status);
    if (error instanceof GoalError || error?.name === 'GoalError') {
      return c.json({ error: error.message, code: error.code ?? 'goals/error', details: error.details ?? {} }, Number.isInteger(error.status) ? error.status : 400);
    }
    return productError(c, error);
  };
  // Atomic multi-statement queue operation. Never wrap a GoalService call in
  // this helper: the service opens its own BEGIN IMMEDIATE transaction.
  const immediateTransaction = (work) => {
    db.exec('BEGIN IMMEDIATE');
    try { const out = work(); db.exec('COMMIT'); return out; }
    catch (error) { try { db.exec('ROLLBACK'); } catch { /* no transaction active */ } throw error; }
  };
  const queueTombstonePresent = (row) => Boolean(promptMeta(row).tombstone);
  const queueCounts = (projectId) => {
    const visible = "json_extract(COALESCE(metadata_json,'{}'),'$.tombstone') IS NULL";
    const count = (where) => db.prepare(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND ${where}`).get(projectId).c;
    return {
      queued: count(`status = 'queued' AND ${visible}`),
      waiting: count(`status = 'waiting' AND ${visible}`),
      running: count(`status = 'running'`),
      deleted: count(`json_extract(COALESCE(metadata_json,'{}'),'$.tombstone') IS NOT NULL`),
      total: count(visible),
    };
  };
  const dedupeBlockers = (list) => {
    const seen = new Set(); const out = [];
    for (const blocker of list) {
      const key = `${blocker.code}|${blocker.goalId ?? ''}|${blocker.stopId ?? ''}|${JSON.stringify(blocker.dependencyIds ?? blocker.scope ?? '')}`;
      if (seen.has(key)) continue;
      seen.add(key); out.push(blocker);
    }
    return out;
  };
  // A goal attached directly to a prompt, or to the prompt's conversation,
  // governs that prompt. One active attachment per goal is considered.
  const goalAttachmentRowsForPrompt = (run) => {
    if (!run) return [];
    const conversationId = run.conversation_id ?? null;
    const rows = db.prepare(`SELECT ga.id AS attachment_id, ga.goal_id, ga.prompt_run_id, ga.conversation_id
        FROM goal_attachments ga
        WHERE ga.detached_at IS NULL AND (ga.prompt_run_id = ? OR (? IS NOT NULL AND ga.conversation_id = ?))
        ORDER BY CASE WHEN ga.prompt_run_id = ? THEN 0 ELSE 1 END, ga.rowid ASC`)
      .all(run.id, conversationId, conversationId, run.id);
    const seen = new Set(); const out = [];
    for (const row of rows) { if (seen.has(row.goal_id)) continue; seen.add(row.goal_id); out.push(row); }
    return out;
  };
  const goalSummariesForRun = (run, cache = new Map()) => {
    const out = [];
    for (const attachment of goalAttachmentRowsForPrompt(run)) {
      let view = cache.get(attachment.goal_id);
      if (view === undefined) {
        try { view = goals.get({ goalId: attachment.goal_id, actorId: runActorId(run) }); } catch { view = null; }
        cache.set(attachment.goal_id, view);
      }
      if (!view) continue;
      out.push({
        id: view.id, title: view.title, state: view.state, stateLabel: view.stateLabel, isDone: view.isDone,
        priority: view.priority, dispatchFrozen: view.dispatchFrozen, progress: view.progress,
        dispatch: view.dispatch, roundGuard: view.roundGuard, attachmentId: attachment.attachment_id,
      });
    }
    return out;
  };
  // Additive Goal fields exposed on every prompt run view.
  const promptGoalFields = (run, cache = new Map()) => {
    const list = goalSummariesForRun(run, cache);
    const primary = list.find((goal) => goal.state !== 'archived' && goal.state !== 'deleted') ?? list[0] ?? null;
    return {
      goals: list,
      goalId: primary?.id ?? null,
      goalTitle: primary?.title ?? null,
      goalState: primary?.state ?? null,
      goalProgress: primary?.progress ?? null,
    };
  };
  const promptModelBinding = (run) => {
    if (run.requested_model_id) {
      const row = db.prepare('SELECT id, identifier, source, lifecycle FROM models WHERE id = ?').get(run.requested_model_id);
      if (!row) return { modelId: run.requested_model_id, identifier: null, local: false, usable: false, reason: 'model_not_found' };
      const usable = row.source === 'ollama' && ['qualified', 'active'].includes(row.lifecycle);
      return { modelId: row.id, identifier: row.identifier, local: row.source === 'ollama', usable, reason: usable ? null : 'model_not_active' };
    }
    const capacity = parseJsonLoose(run.capacity_json, null);
    if (capacity && typeof capacity === 'object' && !Array.isArray(capacity)) {
      const identifier = typeof capacity.modelIdentifier === 'string' && capacity.modelIdentifier
        ? capacity.modelIdentifier
        : (typeof capacity.identifier === 'string' && capacity.identifier ? capacity.identifier : null);
      if (identifier) {
        const row = capacity.modelId ? db.prepare('SELECT id, identifier, source, lifecycle FROM models WHERE id = ?').get(capacity.modelId) : null;
        const usable = !capacity.modelId || Boolean(row && row.source === 'ollama' && ['qualified', 'active'].includes(row.lifecycle));
        return {
          modelId: capacity.modelId ?? row?.id ?? null, identifier: row?.identifier ?? identifier,
          local: (row?.source ?? 'ollama') === 'ollama', usable, reason: usable ? null : 'model_not_active',
        };
      }
    }
    if (!['execute', 'autonomous'].includes(run.mode)) {
      const pick = pickConversationModel();
      if (pick?.identifier) return { modelId: pick.id, identifier: pick.identifier, local: true, usable: true, reason: null };
    }
    return { modelId: null, identifier: null, local: false, usable: false, reason: 'model_unresolved' };
  };
  const manualApprovalBlockers = (run) => {
    if (run.permission_mode !== 'manual' || !['execute', 'autonomous'].includes(run.mode)) return [];
    if (!run.manual_proposal_id) return [{ code: 'manual_approval_required', message: 'manual approval is required before this run can execute' }];
    const proposal = db.prepare('SELECT id, state, consumed_at, expires_at FROM permission_proposals WHERE id = ?').get(run.manual_proposal_id);
    if (!proposal) return [{ code: 'manual_approval_missing', message: 'the manual approval proposal is missing', proposalId: run.manual_proposal_id }];
    if (proposal.consumed_at) return [{ code: 'manual_approval_consumed', message: 'the one-shot manual approval was already consumed', proposalId: proposal.id }];
    if (proposal.state === 'pending') {
      if (proposal.expires_at && proposal.expires_at <= queueNowIso()) return [{ code: 'manual_approval_expired', message: 'the manual approval proposal expired', proposalId: proposal.id, expiresAt: proposal.expires_at }];
      return [{ code: 'manual_approval_pending', message: 'manual approval is pending owner review', proposalId: proposal.id }];
    }
    if (proposal.state === 'rejected') return [{ code: 'manual_approval_rejected', message: 'the manual approval was rejected', proposalId: proposal.id }];
    if (proposal.state !== 'approved') return [{ code: 'manual_approval_required', message: `manual approval is ${proposal.state}`, proposalId: proposal.id }];
    return [];
  };
  const promptDependencyBlockers = (run) => {
    const list = parseJsonLoose(run.dependencies_json, []);
    if (!Array.isArray(list) || list.length === 0) return [];
    const pending = [];
    for (const dependencyId of list) {
      if (typeof dependencyId !== 'string') { pending.push({ id: String(dependencyId), status: 'invalid' }); continue; }
      const dependency = db.prepare('SELECT id, status FROM prompt_runs WHERE id = ?').get(dependencyId);
      if (!dependency) { pending.push({ id: dependencyId, status: 'missing' }); continue; }
      if (!['completed', 'cancelled'].includes(dependency.status)) pending.push({ id: dependency.id, status: dependency.status });
    }
    if (!pending.length) return [];
    return [{
      code: 'dependency_incomplete',
      message: `waiting on dependent prompts: ${pending.map((p) => `${p.id} (${p.status})`).join(', ')}`,
      dependencies: pending, dependencyIds: pending.map((p) => p.id),
    }];
  };
  // Goal dispatch + model policy only (no prompt-state/dependency checks).
  const goalGateBlockersForRun = (run) => {
    const attachments = goalAttachmentRowsForPrompt(run);
    if (!attachments.length) return [];
    const reasons = [];
    const actorId = runActorId(run);
    const binding = promptModelBinding(run);
    for (const attachment of attachments) {
      let view;
      try { view = goals.get({ goalId: attachment.goal_id, actorId }); }
      catch (error) { reasons.push({ code: 'goal_not_found', goalId: attachment.goal_id, message: error?.message ?? 'goal not found' }); continue; }
      if (!view.dispatch.allowed) {
        for (const reason of view.dispatch.reasons) reasons.push({ ...reason, goalId: view.id, goalTitle: view.title });
      }
      const policy = view.modelPolicy ?? {};
      const restrictsModelName = (policy.allowed?.length ?? 0) > 0 || (policy.denied?.length ?? 0) > 0;
      if (binding.identifier) {
        try {
          const checked = goals.checkModelPolicy({ goalId: view.id, actorId, model: binding.identifier, local: binding.local });
          for (const violation of checked.violations ?? []) reasons.push({ ...violation, goalId: view.id, goalTitle: view.title, model: binding.identifier });
        } catch (error) {
          if (error instanceof GoalError) reasons.push({ code: error.code ?? 'goals/model-policy-error', goalId: view.id, goalTitle: view.title, message: error.message });
          else throw error;
        }
      } else if (restrictsModelName) {
        reasons.push({
          code: 'model_policy_unresolved', goalId: view.id, goalTitle: view.title,
          message: 'the goal model policy constrains the model but this prompt has no bound model; choose an explicit local model',
        });
      }
    }
    return dedupeBlockers(reasons);
  };
  // An active emergency stop's DB trigger rejects a claim with a SQLite error.
  // Report the same freeze up-front as a deterministic dispatch blocker so
  // send-now / run-next / queue reads explain WHY dispatch is frozen instead of
  // surfacing a generic claim-not-acquired result.
  const emergencyDispatchBlockers = (run) => {
    if (!run?.id) return [];
    let check;
    try { check = emergencyControl.checkDispatch({ promptRunId: run.id }); }
    catch { return []; }
    if (check.allowed) return [];
    return check.blockers.map((blocker) => ({
      ...blocker,
      code: 'dispatch_frozen',
      message: `dispatch is frozen by emergency stop ${blocker.stopId} (${blocker.control})`,
    }));
  };
  const promptDispatchBlockers = (run, { inFlight = false } = {}) => {
    if (!run) return [];
    const reasons = [];
    if (!inFlight) {
      if (run.status === 'running' || run.lease_owner) {
        return [{ code: 'prompt_claimed', message: 'prompt is claimed/running; a running prompt is never mutated' }];
      }
      if (queueTombstonePresent(run)) return [{ code: 'prompt_deleted', message: 'prompt was deleted from the queue (tombstoned)' }];
      if (run.cancel_requested) reasons.push({ code: 'cancel_requested', message: 'prompt is flagged for cancellation' });
      const budgetHold = promptMeta(run).v7BudgetHold;
      if (budgetHold && typeof budgetHold === 'object') {
        reasons.push({
          code: typeof budgetHold.code === 'string' ? budgetHold.code : 'budget_blocked',
          message: typeof budgetHold.message === 'string' ? budgetHold.message : 'budget enforcement holds this prompt',
          budgetHold: true, since: budgetHold.at ?? null,
        });
      }
      if (!['queued', 'waiting'].includes(run.status)) {
        reasons.push({ code: 'prompt_not_queued', message: `prompt status ${run.status} cannot be dispatched`, status: run.status });
        return dedupeBlockers(reasons);
      }
    }
    reasons.push(...promptDependencyBlockers(run));
    reasons.push(...manualApprovalBlockers(run));
    const binding = promptModelBinding(run);
    if (run.requested_model_id && !binding.usable) {
      reasons.push({ code: 'model_unavailable', message: `the selected model ${run.requested_model_id} is no longer available or eligible`, modelId: run.requested_model_id });
    }
    reasons.push(...goalGateBlockersForRun(run));
    reasons.push(...emergencyDispatchBlockers(run));
    return dedupeBlockers(reasons);
  };
  // Only goal-driven holding (goal paused / not active / approval / model) and
  // pending manual approval move an already-queued prompt into waiting.
  const promptHoldBlockers = (run) => dedupeBlockers([...manualApprovalBlockers(run), ...goalGateBlockersForRun(run)]);
  const withHoldMetadata = (meta, blockers) => {
    const next = { ...meta };
    const holds = next.goalHold && typeof next.goalHold === 'object' && !Array.isArray(next.goalHold) ? { ...next.goalHold } : {};
    for (const blocker of blockers) {
      if (!blocker.goalId) continue;
      holds[blocker.goalId] = { at: queueNowIso(), code: blocker.code };
    }
    if (Object.keys(holds).length) next.goalHold = holds; else delete next.goalHold;
    next.holdReasons = blockers.map((blocker) => ({ code: blocker.code, message: blocker.message ?? '', goalId: blocker.goalId ?? null }));
    return next;
  };
  const holdMetadataForBlockers = (run, blockers) => {
    const meta = withHoldMetadata(promptMeta(run), blockers);
    db.prepare('UPDATE prompt_runs SET metadata_json = ?, updated_at = ? WHERE id = ?').run(promptMetaJson(meta), queueNowIso(), run.id);
    return meta;
  };
  const holdQueuedPromptForBlockers = (run, blockers) => {
    if (!run || run.status !== 'queued' || run.lease_owner) return false;
    holdMetadataForBlockers(run, blockers);
    const changed = db.prepare(`UPDATE prompt_runs SET status = 'waiting', version = COALESCE(version, 1) + 1, updated_at = ?
        WHERE id = ? AND status = 'queued' AND lease_owner IS NULL`).run(queueNowIso(), run.id);
    if (Number(changed.changes ?? 0) !== 1) return false;
    pushStep(run.id, 'Goal hold', blockers.map((blocker) => blocker.code).join(', '));
    return true;
  };
  const holdQueuedPromptsForGoal = (goalId, reasonCode = 'goal_paused') => {
    const rows = db.prepare(`SELECT DISTINCT pr.* FROM goal_attachments ga JOIN prompt_runs pr
        ON (pr.id = ga.prompt_run_id OR (ga.prompt_run_id IS NULL AND ga.conversation_id IS NOT NULL AND pr.conversation_id = ga.conversation_id))
      WHERE ga.goal_id = ? AND ga.detached_at IS NULL AND pr.status = 'queued' AND pr.lease_owner IS NULL
      ORDER BY pr.rowid ASC`).all(goalId);
    let held = 0;
    for (const row of rows) {
      const meta = promptMeta(row);
      const holds = meta.goalHold && typeof meta.goalHold === 'object' && !Array.isArray(meta.goalHold) ? { ...meta.goalHold } : {};
      holds[goalId] = { at: queueNowIso(), code: reasonCode };
      meta.goalHold = holds;
      meta.holdReasons = [{ code: reasonCode, message: `goal ${goalId} is not dispatching`, goalId }];
      const changed = db.prepare(`UPDATE prompt_runs SET status = 'waiting', metadata_json = ?, version = COALESCE(version, 1) + 1, updated_at = ?
          WHERE id = ? AND status = 'queued' AND lease_owner IS NULL`)
        .run(promptMetaJson(meta), queueNowIso(), row.id);
      if (Number(changed.changes ?? 0) === 1) { held++; pushStep(row.id, 'Goal hold', `${reasonCode} · goal ${goalId}`); }
    }
    return held;
  };
  const releaseGoalHeldPrompts = (goalId) => {
    const candidates = db.prepare("SELECT * FROM prompt_runs WHERE status = 'waiting' ORDER BY rowid ASC").all()
      .filter((row) => { const holds = promptMeta(row).goalHold; return holds && typeof holds === 'object' && Object.prototype.hasOwnProperty.call(holds, goalId); });
    let released = 0;
    for (const row of candidates) {
      const meta = promptMeta(row);
      const holds = { ...meta.goalHold };
      delete holds[goalId];
      if (Object.keys(holds).length) meta.goalHold = holds; else delete meta.goalHold;
      delete meta.holdReasons;
      const trial = { ...row, status: 'queued', metadata_json: promptMetaJson(meta) };
      const blockers = promptHoldBlockers(trial);
      if (blockers.length) {
        // Another paused goal / pending approval still governs it: stay waiting.
        holdMetadataForBlockers(trial, blockers);
        continue;
      }
      const changed = db.prepare(`UPDATE prompt_runs SET status = 'queued', metadata_json = ?, version = COALESCE(version, 1) + 1, updated_at = ?
          WHERE id = ? AND status = 'waiting'`).run(promptMetaJson(meta), queueNowIso(), row.id);
      if (Number(changed.changes ?? 0) === 1) { released++; pushStep(row.id, 'Goal resumed', `goal ${goalId} resumed; prompt returned to the scheduler queue`); }
    }
    if (released) scheduler.kick();
    return released;
  };
  // Delivery-only idempotency ledger for inline queue commands. It lives in the
  // existing workforce_settings KV table (no migration): one row per command.
  const queueCommandRead = (commandId) => {
    const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(QUEUE_COMMAND_PREFIX + commandId);
    if (!row) return null;
    return parseJsonLoose(row.value_json, null);
  };
  const queueCommandWrite = (commandId, record) => {
    db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(QUEUE_COMMAND_PREFIX + commandId, promptMetaJson(record), queueNowIso());
    try {
      const count = db.prepare("SELECT COUNT(*) c FROM workforce_settings WHERE key LIKE 'v65q:%'").get().c;
      if (Number(count) > 4000) {
        db.prepare("DELETE FROM workforce_settings WHERE key IN (SELECT key FROM workforce_settings WHERE key LIKE 'v65q:%' ORDER BY updated_at ASC LIMIT 1000)").run();
      }
    } catch { /* best-effort ledger pruning must never break a completed queue operation */ }
  };
  const queueCommandIdOf = (body, c) => {
    const raw = body?.commandId ?? c.req.header('idempotency-key') ?? null;
    if (raw == null) return { commandId: null };
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 160) {
      return { error: 'commandId/Idempotency-Key must be a non-empty string of at most 160 characters' };
    }
    return { commandId: raw };
  };
  const queueStableString = (value) => {
    if (value === null || value === undefined || typeof value !== 'object') return JSON.stringify(value ?? null);
    if (Array.isArray(value)) return `[${value.map(queueStableString).join(',')}]`;
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${queueStableString(value[key])}`).join(',')}}`;
  };
  const queueCommandFingerprint = (kind, promptId, projectId, payload) => createHash('sha256')
    .update(queueStableString({ kind, promptId, projectId, payload })).digest('hex');
  // Returns the stored record for a matching replay or throws a 409 when the
  // same command id was already used for a different request.
  const queueCommandReplay = (commandId, expected) => {
    if (!commandId) return null;
    const record = queueCommandRead(commandId);
    if (!record) return null;
    if (record.kind !== expected.kind || record.promptId !== expected.promptId || record.projectId !== expected.projectId || record.fingerprint !== expected.fingerprint) {
      queueFail(409, 'queue/command-conflict', 'commandId was already used for a different queue operation');
    }
    return record;
  };
  const queueReplayResponse = (c, record) => c.json({ ...record.result, idempotent: true }, record.status ?? 200);
  // ---- send-now ordering groom -------------------------------------------------
  // The shared scheduler owns claiming; it exposes no per-id claim API. To make
  // "send now" dispatch THIS run ahead of other waiting work we temporarily
  // groom only the ordering fields the scheduler reads (priority band +
  // created_at sentinel + project fairness epoch), call the real scheduler.tick()
  // synchronously, verify the real claim (status running + this lease owner),
  // and restore the display fields as soon as the claim is observed. A run that
  // was never claimed is restored immediately. This is never priority-only: the
  // response reports only an actually claimed row.
  const restoreGroomedPrompt = (row, { restoreSchedule = false, clearNext = true } = {}) => {
    const meta = promptMeta(row);
    let changed = false;
    if (clearNext && meta.sendNowNext) { delete meta.sendNowNext; changed = true; }
    if (meta.sendNowGroom) {
      const groom = meta.sendNowGroom;
      delete meta.sendNowGroom;
      db.prepare('UPDATE prompt_runs SET created_at = ?, priority = ?, metadata_json = ?, scheduled_for = ? WHERE id = ?')
        .run(groom.createdAt ?? row.created_at, groom.priority ?? row.priority, promptMetaJson(meta),
          restoreSchedule ? (groom.scheduledFor ?? null) : (row.scheduled_for ?? null), row.id);
      return { row: db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(row.id), changed: true };
    }
    if (changed) db.prepare('UPDATE prompt_runs SET metadata_json = ? WHERE id = ?').run(promptMetaJson(meta), row.id);
    return { row: changed ? db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(row.id) : row, changed };
  };
  const groomPromptRow = (row) => {
    const meta = promptMeta(row);
    meta.sendNowGroom = { createdAt: row.created_at, priority: row.priority, scheduledFor: row.scheduled_for ?? null, at: queueNowIso() };
    db.prepare('UPDATE prompt_runs SET priority = ?, created_at = ?, scheduled_for = NULL, metadata_json = ?, updated_at = ? WHERE id = ?')
      .run('critical', QUEUE_GROOM_TS, promptMetaJson(meta), queueNowIso(), row.id);
  };
  const attemptImmediateClaim = (row) => {
    const freshBefore = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(row.id);
    if (!freshBefore) return { claimed: false, reason: 'prompt_not_found' };
    if (freshBefore.status !== 'queued') return { claimed: false, reason: `status_${freshBefore.status}`, row: freshBefore };
    const previousFairness = db.prepare('SELECT queue_last_dispatched_at FROM projects WHERE id = ?').get(freshBefore.project_id)?.queue_last_dispatched_at ?? null;
    groomPromptRow(freshBefore);
    db.prepare('UPDATE projects SET queue_last_dispatched_at = NULL WHERE id = ?').run(freshBefore.project_id);
    let thrown = null;
    try { scheduler.tick(); } catch (error) { thrown = error; }
    let after = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(freshBefore.id);
    const claimed = Boolean(after && after.status === 'running' && after.lease_owner === scheduler.ownerId);
    if (!claimed) {
      after = after ? restoreGroomedPrompt(after, { restoreSchedule: true, clearNext: false }).row : after;
      db.prepare('UPDATE projects SET queue_last_dispatched_at = ? WHERE id = ?').run(previousFairness, freshBefore.project_id);
    }
    return { claimed, row: after, thrown, reason: claimed ? null : (after?.status ?? 'missing') };
  };
  const queueLaneStatus = (projectId) => {
    const isoNow = queueNowIso();
    let effectiveConcurrency = scheduler.concurrency;
    try { const snap = scheduler.snapshot(); if (Number.isFinite(snap?.effectiveConcurrency)) effectiveConcurrency = snap.effectiveConcurrency; } catch { /* use configured concurrency */ }
    const projectRunning = db.prepare(`SELECT id FROM prompt_runs WHERE project_id = ? AND status = 'running'
        AND lease_expires_at IS NOT NULL AND lease_expires_at > ? ORDER BY COALESCE(started_at, '') ASC, rowid ASC`).all(projectId, isoNow);
    const globalActive = scheduler.active.size;
    return {
      effectiveConcurrency, perProjectConcurrency: scheduler.perProjectConcurrency,
      globalActive, projectRunningIds: projectRunning.map((row) => row.id),
      globalBusy: !(globalActive < effectiveConcurrency),
      projectBusy: !(projectRunning.length < scheduler.perProjectConcurrency),
    };
  };
  const laneBusyReasons = (lane) => {
    const reasons = [];
    if (lane.projectBusy) reasons.push({ code: 'project_lane_busy', message: `project already has ${lane.projectRunningIds.length} running prompt${lane.projectRunningIds.length === 1 ? '' : 's'} (per-project concurrency ${lane.perProjectConcurrency})`, runningPromptIds: lane.projectRunningIds });
    if (lane.globalBusy) reasons.push({ code: 'global_lane_busy', message: `scheduler is at its global concurrency ${lane.effectiveConcurrency}`, active: lane.globalActive });
    return reasons;
  };
  // Goal-aware worker wrapper: the single place where a claimed prompt is
  // checked against its attached Goals and consumes Goal dispatch rounds.
  const goalAwarePromptWorker = async (run, ctx, innerWorker) => {
    const fresh = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(run.id) ?? run;
    const restored = restoreGroomedPrompt(fresh, { restoreSchedule: false, clearNext: true }).row;
    // V7 B4: observe the claim from the durable row (real heartbeat_at +
    // real-progress steps, never prompt text). Advisory only.
    try { v7Runtime?.observePromptRun?.(run.id); } catch { /* observation must never block a claim */ }
    const blockers = promptDispatchBlockers(restored, { inFlight: true });
    if (blockers.length) {
      holdMetadataForBlockers(restored, blockers);
      pushStep(run.id, 'Goal gate', `dispatch held: ${blockers.map((blocker) => blocker.code).join(', ')}`.slice(0, 1000));
      return { status: 'waiting', error: `dispatch blocked: ${blockers.map((blocker) => blocker.code).join(', ')}` };
    }
    // V7.1 P0-01 lifecycle admission: a claimed lifecycle prompt must still
    // match the persisted authorization/attempt/lease (and current owner
    // account/workspace scope) immediately before any worker side effect.
    // Non-lifecycle prompts are untouched ({linked:false}); a lifecycle state
    // fault fails closed (blocked) rather than silently running.
    let v7LifecycleAdmission = null;
    if (v7Lifecycle) {
      try { v7LifecycleAdmission = v7Lifecycle.admitPromptClaim(restored, ctx); }
      catch (error) { v7LifecycleAdmission = { linked: true, allowed: false, code: 'lifecycle/admission-error', reason: error?.message ?? 'lifecycle admission failed' }; }
    }
    if (v7LifecycleAdmission && v7LifecycleAdmission.allowed === false) {
      pushStep(run.id, 'Lifecycle admission', `blocked: ${v7LifecycleAdmission.code} · ${v7LifecycleAdmission.reason ?? ''}`.slice(0, 1000));
      return { status: 'blocked', error: `lifecycle admission blocked: ${v7LifecycleAdmission.reason ?? v7LifecycleAdmission.code}`, code: v7LifecycleAdmission.code };
    }
    // V7 B4 (opt-in): a watchdog escalation blocks ONLY admission — never a
    // kill, cancel or reassignment. The owner can acknowledge it explicitly.
    let v7WatchdogGate = null;
    try { v7WatchdogGate = v7Runtime?.watchdogAdmissionDecision?.(restored.id) ?? null; } catch { v7WatchdogGate = null; }
    if (v7WatchdogGate && v7WatchdogGate.blocked === true) {
      pushStep(run.id, 'Watchdog admission', `blocked: ${v7WatchdogGate.code} · ${v7WatchdogGate.reason ?? 'escalated'}`.slice(0, 1000));
      return { status: 'blocked', error: `watchdog admission blocked: ${v7WatchdogGate.reason ?? v7WatchdogGate.code}`, code: 'v7/watchdog-escalation' };
    }
    // V7 C1 (opt-in): reserve a bounded cost estimate atomically before a goal
    // dispatch round is consumed or any prompt/model dispatch starts. A denial
    // returns the prompt to waiting with a durable budget hold marker.
    let v7BudgetGate = null;
    try { v7BudgetGate = v7Runtime?.reservePromptBudget?.(restored) ?? null; } catch (error) {
      v7BudgetGate = { allowed: false, code: 'budget_gate_error', reason: error?.message ?? String(error) };
    }
    if (v7BudgetGate && v7BudgetGate.allowed === false) {
      v7HoldPromptForBudget(restored, v7BudgetGate);
      return { status: 'waiting', error: `budget hold: ${v7BudgetGate.code ?? 'budget_blocked'} — ${v7BudgetGate.reason ?? ''}`.slice(0, 1000) };
    }
    for (const attachment of goalAttachmentRowsForPrompt(restored)) {
      try {
        const kind = Number(restored.attempts ?? 0) > 1 ? 'retry' : (restored.scheduled_for ? 'scheduled' : 'dispatch');
        const claim = goals.claimDispatch({ goalId: attachment.goal_id, actorId: runActorId(restored), kind, promptRunId: restored.id });
        pushStep(run.id, 'Goal dispatch claimed', `goal ${attachment.goal_id} · round ${claim.round}/${claim.maxRounds}`);
      } catch (error) {
        if (!(error instanceof GoalError) && error?.name !== 'GoalError') throw error;
        const reasons = (Array.isArray(error.details?.reasons) ? error.details.reasons : [{ code: error.code, message: error.message }])
          .map((reason) => ({ ...reason, goalId: attachment.goal_id }));
        try { v7Runtime?.releasePromptBudget?.(restored.id, { reason: 'goal dispatch gate blocked after the budget reservation' }); } catch { /* the outcome path also settles */ }
        holdMetadataForBlockers(restored, reasons);
        pushStep(run.id, 'Goal gate', `dispatch blocked: ${reasons.map((reason) => reason.code).join(', ')}`.slice(0, 1000));
        return { status: 'waiting', error: `goal dispatch blocked: ${error.message}` };
      }
    }
    let outcome;
    try {
      outcome = await innerWorker({ ...restored }, ctx);
    } catch (error) {
      // A thrown worker is a failed dispatch: release the hold (no invented
      // usage) before the scheduler records its failed outcome.
      try {
        v7Runtime?.finalizePromptBudget?.(restored.id, {
          status: 'failed', error: error?.message ?? String(error), code: error?.code,
        }, { aborted: Boolean(ctx?.signal?.aborted), shutdown: ctx?.signal?.reason === 'shutdown' });
      } catch { /* never mask the worker error */ }
      // V7.1 P0-01: record the failed real worker outcome for a lifecycle task
      // (only from the actual worker result path; never invents artifacts).
      try { v7Lifecycle?.recordPromptOutcome?.(restored, ctx, { status: 'failed', error: error?.message ?? String(error), code: error?.code }); } catch { /* bookkeeping must not mask the worker error */ }
      throw error;
    }
    // V7 C1: settle the reservation (reconcile or release) from the real outcome.
    try { v7Runtime?.finalizePromptBudget?.(restored.id, outcome, {
      aborted: Boolean(ctx?.signal?.aborted), shutdown: ctx?.signal?.reason === 'shutdown',
    }); } catch { /* bookkeeping must never change the outcome */ }
    // V7 B4: record the terminal outcome (success or bounded failure signature)
    // with a truthful side-effect state. Nothing here acts on the decision.
    try { v7Runtime?.observePromptOutcome?.(restored.id, outcome); } catch { /* observation must never change the outcome */ }
    // V7.1 P0-01: record attempt/event/artifact/receipt only from the actual
    // scheduler worker result, validating the persisted attempt and lease.
    // Only lifecycle-linked prompt rows are affected; all others are no-ops.
    if (v7Lifecycle) {
      try { v7Lifecycle.recordPromptOutcome(restored, ctx, outcome); }
      catch (error) { pushStep(run.id, 'Lifecycle outcome', `bookkeeping error: ${error?.message ?? error}`.slice(0, 1000)); }
    }
    return outcome;
  };
  const { worker: injectedPromptWorker, ...schedulerRestOptions } = schedulerOptions ?? {};
  const promptWorker = typeof injectedPromptWorker === 'function' ? injectedPromptWorker : runPromptRun;
  // V7.1 P0-01: assigned after the V7 routing/team runtime below; the scheduler
  // worker closure only reads it at claim/outcome time (after initialization).
  let v7Lifecycle = null;
  const scheduler = new DurablePromptScheduler({
    db, worker: (run, ctx) => goalAwarePromptWorker(run, ctx, promptWorker),
    concurrency: Number(process.env.SHALL_PROMPT_CONCURRENCY ?? 2),
    perProjectConcurrency: Number(process.env.SHALL_PROJECT_CONCURRENCY ?? 1),
    pollMs: Number(process.env.SHALL_PROMPT_POLL_MS ?? 500),
    ...(resourceAwareEnvPolicy ? { resourcePolicy: resourceAwareEnvPolicy } : {}),
    ...(resourceProfileAware ? { resourceProfile: resourceProfileAware } : {}),
    ...schedulerRestOptions,
  });

  // V7 schedule executor — materializes a queued safe schedule_run into an
  // ordinary prompt_runs row (same context/permission shape as the owner
  // POST /api/v1/prompts route) and lets the existing DurablePromptScheduler
  // claim and run it. Runs inside the executor's claim transaction.
  const materializeScheduledPrompt = ({ run, schedule, nowIso, commandId, promptText, title }) => {
    const projectId = schedule.project_id;
    if (typeof projectId !== 'string' || !projectId) {
      const error = new Error('schedule has no project target; set projectId before automatic execution');
      error.code = 'schedules/no-project-target';
      throw error;
    }
    const projectRow = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(projectId);
    if (!projectRow || projectRow.workspace_id !== schedule.workspace_id) {
      const error = new Error('schedule target project is missing or outside the schedule workspace');
      error.code = 'schedules/project-target-invalid';
      throw error;
    }
    const backlogRow = db.prepare('SELECT id, archived_at FROM backlogs WHERE id = ?').get('bl_general');
    if (!backlogRow || backlogRow.archived_at) throw new Error('the General backlog is unavailable for scheduled prompts');
    const actorUserId = schedule.owner_user_id;
    const conversationId = `conv_${randomUUID().slice(0, 12)}`;
    const context = createExecutionContext(db, {
      projectId, conversationId, mode: 'ask',
    }, {
      ownerId: actorUserId,
      // Same explicit shared-principal path as the owner prompt/schedule routes.
      initiatorAuthorizer: (input) => goalSharedActorAccess(input),
    });
    const promptPermission = permissions.resolvePromptPermission({ projectId, userId: actorUserId, permissionMode: 'auto' });
    const id = `pr_${randomUUID().slice(0, 8)}`;
    const position = (db.prepare('SELECT COALESCE(MAX(position), 0) p FROM prompt_runs WHERE project_id = ?').get(projectId).p ?? 0) + 1;
    const model = pickConversationModel();
    const capacity = model ? {
      type: 'local_model', identifier: model.identifier, modelId: model.id, modelIdentifier: model.identifier,
    } : null;
    const metadata = {
      commandId,
      schedule: {
        version: 1, runId: run.id, scheduleId: schedule.id,
        occurrenceId: run.occurrence_id, attempt: run.attempt, catchUp: Boolean(run.catch_up),
      },
    };
    conversations.ensure({ id: conversationId, projectId, title: String(title).slice(0, 160) });
    db.prepare(`INSERT INTO prompt_runs
        (id, project_id, prompt_text, title, priority, position, mode, requested_role, context_json, capacity_json,
         conversation_id, backlog_id, parent_prompt_id, scheduled_for, dependencies_json, created_at, updated_at, status, metadata_json,
         permission_mode, permission_grant_id, requested_model_id, manual_proposal_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, projectId, promptText, title, 'medium', position, context.mode, null, JSON.stringify(context),
      capacity ? JSON.stringify(capacity) : null, conversationId, 'bl_general', null, null, '[]',
      nowIso, nowIso, 'queued', JSON.stringify(metadata),
      'auto', promptPermission.grant?.id ?? null, null, null,
    );
    persistExecutionContext(db, context, { promptRunId: id });
    conversations.markMessage(conversationId, projectId, { titleHint: title });
    pushStep(id, 'Scheduled run', `schedule ${schedule.id} · occurrence ${run.occurrence_id} · attempt ${run.attempt} · safe prompt`);
    return { id, conversationId, promptText, status: 'queued' };
  };

  const scheduleExecutor = new ScheduleExecutor({
    db, schedules, scheduler,
    clock: typeof scheduleNow === 'function' ? scheduleNow : () => Date.now(),
    materializePrompt: materializeScheduledPrompt,
  });
  // Wrap the scheduler worker so every terminal prompt outcome is written
  // through ScheduleService.finishRun (retry / pause / skip policy lives there).
  scheduler.worker = scheduleExecutor.wrapWorker(scheduler.worker);

  app.get('/api/v1/execution/resources', (c) => c.json(
    typeof scheduler.resourceStatus === 'function'
      ? scheduler.resourceStatus()
      : { enabled: false, effectiveConcurrency: scheduler.concurrency, reasons: ['resource-aware scheduler not available'] },
  ));

  // =========================================================================
  // V7 runtime wiring — C1 budget ledger / B4 run watchdog / C2 hardware
  // intelligence. Additive: scheduler claiming and every existing route are
  // unchanged. The routes below rely on the central auth gate: when auth is
  // configured they require a live session (401 otherwise) and stay on the
  // instance-owner-only fallthrough (non-owner 403 authz/route-not-wired);
  // unconfigured legacy mode keeps the bootstrap-owner behaviour unchanged.
  // No route below dispatches, kills, reassigns, unloads or calls a provider.
  // =========================================================================
  const v7NowFn = typeof v7Now === 'function' ? v7Now : () => Date.now();
  const v7BaseHostFacts = createHostResourceFacts();
  const v7LiveHostFacts = typeof v7HostResourceFacts === 'function'
    ? v7HostResourceFacts
    : (() => {
      try {
        const sample = sampleResources({ now: v7NowFn });
        const probed = v7BaseHostFacts({ sample });
        let cpuModel = null;
        try { cpuModel = osCpus?.()?.[0]?.model ?? null; } catch { cpuModel = null; }
        return {
          ...sample,
          ...probed,
          host: {
            ...(probed.host ?? sample.host ?? {}),
            ...(cpuModel ? { cpuModel } : {}),
            os: `${process.platform} ${process.arch}`,
          },
        };
      } catch { return {}; }
    })();
  const v7HardwareLoadedModelsInjected = typeof v7HardwareLoadedModels === 'function' || Array.isArray(v7HardwareLoadedModels);
  const v7LoadedModelsSeam = v7HardwareLoadedModelsInjected
    ? v7HardwareLoadedModels
    : (modelRelease && typeof modelRelease.loadedModelsFacts === 'function'
      ? () => modelRelease.loadedModelsFacts()
      : null);
  v7Runtime = createV7Runtime({
    db,
    now: v7NowFn,
    ownerUserId: bootstrap.owner.id,
    hostFacts: v7LiveHostFacts,
    jobs: typeof v7HardwareJobs === 'function' || Array.isArray(v7HardwareJobs) ? v7HardwareJobs : null,
    scheduler,
    loadedModels: v7LoadedModelsSeam,
    hardwareProfile: v7HardwareProfile,
    hardwareThresholds: v7HardwareThresholds,
    watchdogPolicy: v7WatchdogPolicy,
    budgetTimezone: v7BudgetTimezone,
    budgetCurrency: v7BudgetCurrency,
    hardwareEnforcement: v7HardwareEnforcement === true,
    budgetEnforcement: v7BudgetEnforcement === true,
    watchdogAdmissionBlock: v7WatchdogAdmissionBlock === true,
    hardwareUnload: v7HardwareUnloadFlag,
    unloadModel: v7HardwareUnloadFlag && ollamaRuntime && typeof ollamaRuntime.unloadModel === 'function'
      ? (name) => ollamaRuntime.unloadModel(name) : null,
    refreshLoadedModels: v7HardwareUnloadFlag && !v7HardwareLoadedModelsInjected && modelRelease
      && typeof modelRelease.refresh === 'function'
      ? () => modelRelease.refresh() : null,
    noteModelUnloaded: v7HardwareUnloadFlag && !v7HardwareLoadedModelsInjected && modelRelease
      && typeof modelRelease.markUnloaded === 'function'
      ? (name) => modelRelease.markUnloaded(name) : null,
    hardwareUnloadTimeoutMs: v7HardwareUnloadTimeoutMs,
    hardwareUnloadCooldownMs: v7HardwareUnloadCooldownMs,
    promptCostEstimator: typeof v7PromptCostEstimator === 'function' ? v7PromptCostEstimator : null,
    promptCostActual: typeof v7PromptCostActual === 'function' ? v7PromptCostActual : null,
  });

  // V7 C3 Context Manager + C4 encrypted backup runtime wiring. Two additive
  // workforce_settings rows (no migration); see docs/implementation/workstreams/
  // v7-context-backup-wiring.md. Routes below are owner-only through the
  // existing central auth gate (signed-out 401, non-owner 403).
  const v7ContextBackup = createV7ContextBackup({
    db,
    dataDir: runtimeDataDir,
    databasePath: databasePath === ':memory:' ? null : databasePath,
    ownerUserId: bootstrap.owner.id,
    now: v7NowFn,
    passphrase: v7BackupPassphrase,
    security: v7BackupSecurity,
    safeSnapshot: v7BackupSafeSnapshot,
  });

  // V7 D1 Mission Control + morning report and V7 C1 Night Shift controller
  // over the canonical store. Read-mostly owner-scoped service; Night Shift
  // state lives in the single workforce_settings row v7.nightshift.state.v1.
  // No route in this slice dispatches/executes a task or kills a process.
  const v7Orchestration = createV7Orchestration({
    db,
    ownerUserId: bootstrap.owner.id,
    now: v7NowFn,
    runtime: v7Runtime,
    hostReadiness: v7NightShiftHostReadiness,
    timezone: typeof v7MissionTimezone === 'string' && v7MissionTimezone.trim()
      ? v7MissionTimezone.trim() : 'UTC',
  });

  // -------------------------------------------------------------------------
  // V7 C1 Night Shift executor — a persisted controller dispatch decision
  // becomes one ordinary owner prompt_runs row (the same ask/auto context and
  // permission shape as POST /api/v1/prompts and the schedule executor) that
  // the existing DurablePromptScheduler claims and runs. No provider/model is
  // called by this wiring and it has no timer of its own: the owner route
  // POST /api/v1/v7/night-shift/execute and the opt-in autoRunNightShift flag
  // (default OFF) are the only entry points. See
  // docs/implementation/workstreams/v7-nightshift-execution.md.
  // -------------------------------------------------------------------------
  const materializeNightShiftPrompt = ({ session, task, attempt, dispatchId, commandId, nowIso }) => {
    if (!session || typeof session.id !== 'string' || typeof session.workspaceId !== 'string') {
      throw new Error('night shift dispatch has no confirmed session');
    }
    if (session.ownerId !== bootstrap.owner.id) {
      throw new Error('night shift session owner is not the instance owner');
    }
    const projectId = task?.projectId;
    const projectRow = typeof projectId === 'string'
      ? db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(projectId) : null;
    if (!projectRow || projectRow.workspace_id !== session.workspaceId) {
      const error = new Error('night shift task project is missing or outside the confirmed workspace');
      error.code = 'nightshift/project-target-invalid';
      throw error;
    }
    const backlogRow = db.prepare('SELECT id, archived_at FROM backlogs WHERE id = ?').get('bl_general');
    if (!backlogRow || backlogRow.archived_at) throw new Error('the General backlog is unavailable for Night Shift prompts');
    const actorUserId = session.ownerId;
    const promptText = buildNightShiftPromptText(task, session.id);
    const title = nightShiftPromptTitle(task, promptText);
    const conversationId = `conv_${randomUUID().slice(0, 12)}`;
    // Same explicit shared-principal authorizer and policy-bounded ask/auto
    // prompt semantics as the owner prompt route and the schedule executor.
    // No execute/autonomous escalation, no tool-policy injection, no approval
    // bypass: the controller's approval was already checked/consumed.
    const context = createExecutionContext(db, {
      projectId, conversationId, mode: 'ask',
    }, {
      ownerId: actorUserId,
      initiatorAuthorizer: (input) => goalSharedActorAccess(input),
    });
    const promptPermission = permissions.resolvePromptPermission({ projectId, userId: actorUserId, permissionMode: 'auto' });
    const id = `pr_${randomUUID().slice(0, 8)}`;
    const position = (db.prepare('SELECT COALESCE(MAX(position), 0) p FROM prompt_runs WHERE project_id = ?').get(projectId).p ?? 0) + 1;
    const model = pickConversationModel();
    const capacity = model ? {
      type: 'local_model', identifier: model.identifier, modelId: model.id, modelIdentifier: model.identifier,
    } : null;
    const metadata = {
      commandId,
      nightShift: {
        version: 1,
        sessionId: session.id,
        taskId: task.id,
        attempt,
        dispatchId,
        digest: task.digest,
        projectId,
        workspaceId: session.workspaceId,
        category: task.category,
        tools: Array.isArray(task.tools) ? [...task.tools] : [],
        writeScopes: Array.isArray(task.writeScopes) ? [...task.writeScopes] : [],
      },
    };
    conversations.ensure({ id: conversationId, projectId, title: title.slice(0, 160) });
    db.prepare(`INSERT INTO prompt_runs
        (id, project_id, prompt_text, title, priority, position, mode, requested_role, context_json, capacity_json,
         conversation_id, backlog_id, parent_prompt_id, scheduled_for, dependencies_json, created_at, updated_at, status, metadata_json,
         permission_mode, permission_grant_id, requested_model_id, manual_proposal_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, projectId, promptText, title, 'medium', position, context.mode, null, JSON.stringify(context),
      capacity ? JSON.stringify(capacity) : null, conversationId, 'bl_general', null, null, '[]',
      nowIso, nowIso, 'queued', JSON.stringify(metadata),
      'auto', promptPermission.grant?.id ?? null, null, null,
    );
    persistExecutionContext(db, context, { promptRunId: id });
    conversations.markMessage(conversationId, projectId, { titleHint: title });
    pushStep(id, 'Night Shift task', `session ${session.id} · task ${task.id} · attempt ${attempt} · safe prompt`);
    return { id, conversationId, promptText, status: 'queued' };
  };

  const nightShiftExecutor = new NightShiftExecutor({
    db, scheduler,
    clock: v7NowFn,
    stateKey: V7_NIGHT_SHIFT_STATE_KEY,
    actor: V7_NIGHT_SHIFT_ACTOR,
    authorizedActors: [V7_NIGHT_SHIFT_ACTOR],
    materializePrompt: materializeNightShiftPrompt,
    actualCostMinor: typeof v7NightShiftActualCost === 'function' ? v7NightShiftActualCost : null,
  });
  // Outermost wrapper: a linked prompt of a stopped/expired session is refused
  // before it starts and a real prompt outcome is reported to the controller.
  scheduler.worker = nightShiftExecutor.wrapWorker(scheduler.worker);

  // V7 D3 — owner-managed mobile remote control (remoteControl pure core).
  // The pure module is in-memory; v7RemoteRuntime journals every state change
  // in workforce_settings and deterministically rehydrates it on boot (seed in
  // a 0600 local file). Only the owner-authenticated desktop API is wired —
  // no mobile network transport, relay, push provider or UI exists here. The
  // existing emergencyControl service is the only host execution authority:
  // an accepted emergency_stop command is re-authorized against the paired
  // desktop owner's real permissions and persisted before any effect runs.
  // V7 D3 paired-device transport: shares this exact journaled runtime instance
  // (no second RemoteControlService, no parallel state). Its read-only queue +
  // Goals progress preview is merged into the same snapshot the desktop
  // Refresh route sets; the pure travel evaluator ignores the extra key.
  let v7RemoteMobile = null;
  const v7RemoteSafeSnapshotCombined = (input) => {
    let supplied = null;
    if (typeof v7RemoteSafeSnapshot === 'function') {
      try { supplied = v7RemoteSafeSnapshot(input); } catch { supplied = null; }
    }
    const merged = supplied && typeof supplied === 'object' && !Array.isArray(supplied) ? { ...supplied } : {};
    try { if (v7RemoteMobile) merged.mobileView = v7RemoteMobile.buildSnapshotData(); } catch { /* never fabricate view data */ }
    return merged;
  };
  const v7RemoteRuntime = createV7RemoteRuntime({
    db,
    dataDir: runtimeDataDir,
    now: v7NowFn,
    config: v7RemoteConfig && typeof v7RemoteConfig === 'object' ? v7RemoteConfig : undefined,
    verifyIdentity: typeof v7RemoteVerifyIdentity === 'function' ? v7RemoteVerifyIdentity : undefined,
    verifyStrongConfirmation: typeof v7RemoteVerifyStrongConfirmation === 'function'
      ? v7RemoteVerifyStrongConfirmation : undefined,
    safeSnapshot: v7RemoteSafeSnapshotCombined,
    emergencyControl,
    accountMigration,
    principalAuthz,
    dispatchEmergencyStops: v7RemoteDispatchEmergencyStops !== false,
  });
  v7RemoteMobile = createV7RemoteMobile({
    runtime: v7RemoteRuntime,
    db,
    goals,
    ownerUserId: bootstrap.owner.id,
    now: v7NowFn,
  });

  // V7 B2/B3 — provider inventory/routing decisions + Auto Team planning over
  // two additive workforce_settings rows (no migration). Every route below is
  // owner-only through the central auth gate; decisions/plans never dispatch,
  // call a provider, spend or grant runtime permissions. See
  // docs/implementation/workstreams/v7-routing-team-wiring.md.
  const v7RoutingTeam = createV7RoutingTeamRuntime({
    db,
    ownerUserId: bootstrap.owner.id,
    now: v7NowFn,
  });

  // V7.1 P0-01 — durable lifecycle coordinator. State lives in additive
  // workforce_settings rows ('v7.lifecycle.run.<runId>', no migration). It
  // creates prompts only through the existing owner /api/v1/prompts route and
  // is driven by the existing DurablePromptScheduler worker claims/outcomes.
  v7Lifecycle = createV7LifecycleRuntime({
    db,
    ownerUserId: bootstrap.owner.id,
    now: v7NowFn,
    leaseMs: v7LifecycleLeaseMs,
  });

  // =========================================================================
  // V7 claim-time enforcement (opt-in, DEFAULT OFF).
  //   - hardware: cap new claims at min(configured concurrency,
  //     hardware limits.maxConcurrency); missing facts fail safe to 0 claims;
  //   - budget: reserve/reconcile/release a bounded cost estimate per prompt
  //     through the existing v7 budget ledger before any prompt/model dispatch;
  //   - watchdog: advisory only; an escalated run is admission-blocked (never
  //     killed or reassigned) only when SHALL_V7_WATCHDOG_ADMISSION_BLOCK=1.
  // The scheduler itself is untouched: a gated tick temporarily lowers its
  // public concurrency field for the duration of one synchronous tick, and a
  // budget denial turns the claimed row into a durable `waiting` hold that is
  // re-queued once a pure preflight allows it again.
  // =========================================================================
  const v7HardwareEnforcementOn = v7HardwareEnforcement === true;
  const v7BudgetEnforcementOn = v7BudgetEnforcement === true;
  const v7WatchdogAdmissionOn = v7WatchdogAdmissionBlock === true;

  const v7HoldPromptForBudget = (run, decision) => {
    const meta = promptMeta(run);
    meta.v7BudgetHold = {
      at: queueNowIso(),
      code: typeof decision?.code === 'string' ? decision.code : 'budget_blocked',
      message: String(decision?.reason ?? 'a configured budget limit blocks dispatch').slice(0, 500),
      source: decision?.source ?? null,
      metric: decision?.metric ?? null,
    };
    db.prepare('UPDATE prompt_runs SET metadata_json = ?, updated_at = ? WHERE id = ?').run(promptMetaJson(meta), queueNowIso(), run.id);
    pushStep(run.id, 'Budget hold', `${meta.v7BudgetHold.code}: ${meta.v7BudgetHold.message}`.slice(0, 1000));
  };

  const v7ReleaseBudgetHeldPrompts = () => {
    if (!v7BudgetEnforcementOn) return 0;
    let rows;
    try { rows = db.prepare("SELECT * FROM prompt_runs WHERE status = 'waiting' ORDER BY rowid ASC").all(); } catch { return 0; }
    let released = 0;
    for (const row of rows) {
      const meta = promptMeta(row);
      if (!meta.v7BudgetHold) continue;
      const nextMeta = { ...meta };
      delete nextMeta.v7BudgetHold;
      const trial = { ...row, status: 'queued', metadata_json: promptMetaJson(nextMeta) };
      let blockers;
      try { blockers = promptDispatchBlockers(trial); } catch { continue; }
      if (blockers.length) continue;
      let gate;
      try { gate = v7Runtime.preflightPromptBudget(trial); } catch { continue; }
      if (!gate?.allowed) continue;
      const changed = db.prepare(`UPDATE prompt_runs SET status = 'queued', metadata_json = ?, version = COALESCE(version, 1) + 1, updated_at = ?
          WHERE id = ? AND status = 'waiting' AND lease_owner IS NULL`)
        .run(promptMetaJson(nextMeta), queueNowIso(), row.id);
      if (Number(changed.changes ?? 0) === 1) {
        released += 1;
        pushStep(row.id, 'Budget released', `budget gate allows dispatch again (${gate.reason ?? gate.code ?? 'allowed'})`.slice(0, 1000));
      }
    }
    return released;
  };

  if (v7HardwareEnforcementOn || v7BudgetEnforcementOn || v7WatchdogAdmissionOn) {
    const v7OriginalSchedulerTick = scheduler.tick;
    let v7TickRetryTimer = null;
    const v7ScheduleGateRetry = () => {
      if (v7TickRetryTimer || !scheduler.started || scheduler.stopping) return;
      v7TickRetryTimer = setTimeout(() => {
        v7TickRetryTimer = null;
        try { scheduler.tick(); } catch { /* the next poll retries */ }
      }, Math.max(10, Number(scheduler.pollMs ?? 500) || 500));
      v7TickRetryTimer.unref?.();
    };
    scheduler.tick = function v7EnforcedSchedulerTick(...args) {
      if (v7BudgetEnforcementOn) {
        try { v7ReleaseBudgetHeldPrompts(); } catch { /* promotion retries on the next tick */ }
        try { v7Runtime?.sweepPromptBudgetHolds?.(); } catch { /* sweep retries on the next tick */ }
      }
      if (v7HardwareEnforcementOn) {
        let queued = 0;
        try {
          queued = Number(db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status = 'queued' AND cancel_requested = 0 AND lease_owner IS NULL").get()?.c ?? 0);
        } catch { queued = 0; }
        // Only spend a hardware evaluation when a claim is actually possible.
        if (queued > 0 && this.active.size < this.concurrency) {
          let gate = null;
          try { gate = v7Runtime?.hardwareAdmissionDecision?.(); } catch { gate = null; }
          const cap = gate && Number.isFinite(gate.cap) ? Math.max(0, Math.trunc(gate.cap)) : 0;
          if (!gate || gate.allowed !== true || cap <= 0) {
            v7ScheduleGateRetry();
            return;
          }
          const configured = this.concurrency;
          if (cap < configured) {
            this.concurrency = cap;
            try { return v7OriginalSchedulerTick.apply(this, args); }
            finally { this.concurrency = configured; }
          }
        }
      }
      return v7OriginalSchedulerTick.apply(this, args);
    };

    // Promote budget-held prompts after any budget mutation (route handlers
    // resolve a hold without waiting for the next scheduler poll).
    if (v7BudgetEnforcementOn && v7Runtime?.budget) {
      for (const name of ['setLimit', 'removeLimit', 'setUnattendedProfile', 'grantBillingPermission', 'revokeBillingPermission', 'reserve', 'reconcile', 'release', 'quarantineExpired', 'resolveUnknown']) {
        const original = v7Runtime.budget[name];
        if (typeof original !== 'function') continue;
        v7Runtime.budget[name] = (...bargs) => {
          const result = original(...bargs);
          try { if (v7ReleaseBudgetHeldPrompts() > 0) scheduler.kick(); } catch { /* promotion retries on the next tick */ }
          return result;
        };
      }
    }
    if (v7BudgetEnforcementOn) {
      try { v7Runtime?.sweepPromptBudgetHolds?.(); } catch { /* retried on the next tick */ }
      try { v7ReleaseBudgetHeldPrompts(); } catch { /* retried on the next tick */ }
    }
  }

  const v7JsonBody = async (c) => {
    const raw = await c.req.text().catch(() => '');
    if (!raw.trim()) return { ok: true, body: {} };
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
      return { ok: true, body: parsed };
    } catch { return { ok: false }; }
  };
  const v7BadBody = (c) => c.json({ error: 'a JSON object body is required', code: 'v7/invalid-body' }, 400);
  const v7ErrorResponse = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'v7/error';
    let status = 500;
    if (error instanceof V7RuntimeError || error?.name === 'V7RuntimeError') {
      status = Number.isInteger(error.status) ? error.status : 400;
    } else if (error?.name === 'BudgetLedgerError' || code.startsWith('budget/')) {
      status = code === 'budget/unknown-reservation' || code === 'budget/unknown-usage' ? 404
        : code === 'budget/reservation-not-outstanding' || code === 'budget/unknown-already-resolved' ? 409
          : 400;
    } else if (code.startsWith('watchdog/')) {
      status = code === 'watchdog/seq-conflict' ? 409 : 400;
    } else if (code.startsWith('hardware-intelligence/')) {
      status = 400;
    }
    return c.json({ error: error?.message ?? 'v7 runtime error', code }, status);
  };

  app.get('/api/v1/v7/status', (c) => {
    try { return c.json(v7Runtime.status()); } catch (error) { return v7ErrorResponse(c, error); }
  });

  // Owner-only enforcement diagnostics: the opt-in flags, the latest hardware
  // claim-admission gate (cap + reasons), per-prompt reservation records,
  // budget-held prompt ids and advisory watchdog escalations. Read-only.
  app.get('/api/v1/v7/enforcement', (c) => {
    try { return c.json({ enforcement: v7Runtime.enforcementStatus() }); } catch (error) { return v7ErrorResponse(c, error); }
  });

  // ---- C1 budget ledger routes ---------------------------------------------
  app.get('/api/v1/v7/budget', (c) => {
    try { return c.json({ budget: v7Runtime.budget.state() }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.get('/api/v1/v7/budget/limits', (c) => {
    try { return c.json(v7Runtime.budget.limits()); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/limits', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json({ limit: v7Runtime.budget.setLimit(parsed.body) }, 201); } catch (error) { return v7ErrorResponse(c, error); }
  });
  const v7RemoveBudgetLimit = (c) => {
    try {
      const removed = v7Runtime.budget.removeLimit(c.req.param('id'));
      if (!removed) return c.json({ error: 'budget limit not found', code: 'v7/not-found' }, 404);
      return c.json({ removed: true, id: c.req.param('id') });
    } catch (error) { return v7ErrorResponse(c, error); }
  };
  app.post('/api/v1/v7/budget/limits/:id/remove', v7RemoveBudgetLimit);
  app.delete('/api/v1/v7/budget/limits/:id', v7RemoveBudgetLimit);
  const v7BudgetOutstanding = (c) => {
    try { return c.json(v7Runtime.budget.outstanding()); } catch (error) { return v7ErrorResponse(c, error); }
  };
  app.get('/api/v1/v7/budget/outstanding', v7BudgetOutstanding);
  app.get('/api/v1/v7/budget/reservations/outstanding', v7BudgetOutstanding);
  app.post('/api/v1/v7/budget/preflight', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json({ decision: v7Runtime.budget.preflight(parsed.body) }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/reservations', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const decision = v7Runtime.budget.reserve(parsed.body);
      return c.json(decision, decision.allowed ? 201 : 409);
    } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/reservations/:id/reconcile', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    if (!parsed.body.actual || typeof parsed.body.actual !== 'object' || Array.isArray(parsed.body.actual)) {
      return c.json({ error: 'actual usage object is required', code: 'v7/invalid-body' }, 400);
    }
    const options = {};
    for (const key of ['kind', 'allowOverrun', 'note']) {
      if (parsed.body[key] !== undefined) options[key] = parsed.body[key];
    }
    try {
      const reconciliation = v7Runtime.budget.reconcile(c.req.param('id'), parsed.body.actual, options);
      return c.json({ reconciliation }, reconciliation.reconciled === false ? 409 : 200);
    } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/reservations/:id/release', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const options = parsed.body.reason !== undefined ? { reason: parsed.body.reason } : {};
      return c.json({ release: v7Runtime.budget.release(c.req.param('id'), options) });
    } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/quarantine', (c) => {
    try { return c.json({ quarantine: v7Runtime.budget.quarantineExpired() }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/unknown/:usageId/resolve', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json({ resolution: v7Runtime.budget.resolveUnknown(c.req.param('usageId'), parsed.body) }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/unattended-profiles', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    if (typeof parsed.body.id !== 'string' || !parsed.body.id.trim()) {
      return c.json({ error: 'profile id is required', code: 'v7/invalid-body' }, 400);
    }
    try {
      const profile = v7Runtime.budget.setUnattendedProfile(parsed.body.id, {
        ...(parsed.body.additionalPaidLimitMinor !== undefined ? { additionalPaidLimitMinor: parsed.body.additionalPaidLimitMinor } : {}),
      });
      return c.json({ profile }, 201);
    } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/billing-permissions', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const permission = v7Runtime.budget.grantBillingPermission(parsed.body, ownerIdForRequest(c));
      return c.json({ billingPermission: permission }, 201);
    } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/billing-permissions/:id/revoke', (c) => {
    try { return c.json({ billingPermission: v7Runtime.budget.revokeBillingPermission(c.req.param('id')) }); } catch (error) { return v7ErrorResponse(c, error); }
  });

  // ---- B4 run watchdog routes (advisory decisions; no kill/reassign) ------
  app.get('/api/v1/v7/watchdog', (c) => {
    try {
      const requested = Number(c.req.query('events') ?? 100);
      const eventLimit = Number.isFinite(requested) ? Math.trunc(requested) : 100;
      return c.json({ watchdog: v7Runtime.watchdogStatus({ eventLimit }) });
    } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/watchdog/observations', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Runtime.observeWatchdog(parsed.body)); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/watchdog/prompt-runs/:id/observe', (c) => {
    try {
      const result = v7Runtime.observePromptRun(c.req.param('id'));
      if (!result) return c.json({ error: 'prompt run not found', code: 'v7/not-found' }, 404);
      return c.json(result);
    } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/watchdog/observe-active', (c) => {
    try { return c.json({ results: v7Runtime.observeActivePromptRuns() }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  // Owner acknowledgement of an advisory watchdog escalation for one prompt
  // run. It only lets that run be admitted again (a blocked run still needs
  // the existing owner retry operation); it never kills/reassigns anything.
  app.post('/api/v1/v7/watchdog/prompt-runs/:id/ack-escalation', (c) => {
    try { return c.json({ acknowledgement: v7Runtime.acknowledgeWatchdogEscalation(c.req.param('id')) }); } catch (error) { return v7ErrorResponse(c, error); }
  });

  // ---- C2 hardware intelligence routes -------------------------------------
  // GET evaluation is read-only. POST /evaluate (and the explicit profile
  // change) additionally run the opt-in, default-OFF hardware idle-model
  // release executor when SHALL_V7_HARDWARE_UNLOAD=1: the response returns
  // immediately, the unload itself is bounded and its result/audit is stored.
  app.get('/api/v1/v7/hardware', (c) => {
    try { return c.json({ hardware: v7Runtime.evaluateHardware() }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/hardware/evaluate', (c) => {
    try { return c.json({ hardware: v7Runtime.evaluateHardware(undefined, { releaseIdle: true }) }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  // ---- C3 Context Manager + C4 encrypted backup routes ---------------------
  // Owner-only through the existing central auth gate: signed-out -> 401
  // auth/not-signed-in, signed-in non-owner -> 403 authz/route-not-wired (the
  // gate's explicit instance-owner fallthrough; no per-route branch is added).
  // No handler trusts an actor/owner/approvedBy/currentRequirements field or a
  // filesystem path from the caller: actor/owner are server-derived, backup
  // archives are addressed by stored id and restore selection is validated
  // against the archive manifest.
  const v7CbError = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'v7/error';
    const status = Number.isInteger(error?.status) ? error.status : 500;
    return c.json({ error: error?.message ?? 'v7 context/backup error', code }, status);
  };

  app.get('/api/v1/v7/context/status', (c) => {
    try { return c.json(v7ContextBackup.context.status()); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/entries', (c) => {
    try { return c.json(v7ContextBackup.context.list(c.req.query())); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.create(parsed.body), 201); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/entries/:id', (c) => {
    try { return c.json(v7ContextBackup.context.get(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/approve', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.approve(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/edit', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.edit(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/pin', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.pin(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/exclude', (c) => {
    try { return c.json(v7ContextBackup.context.exclude(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/expire', (c) => {
    try { return c.json(v7ContextBackup.context.expire(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/revoke', (c) => {
    try { return c.json(v7ContextBackup.context.revoke(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/review', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.review(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/transfer', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.transfer(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.delete('/api/v1/v7/context/entries/:id', (c) => {
    try { return c.json(v7ContextBackup.context.remove(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/delete', (c) => {
    try { return c.json(v7ContextBackup.context.remove(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/rebuild', (c) => {
    try { return c.json(v7ContextBackup.context.rebuild()); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/retrieve', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.retrieve(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/summarize', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.summarize(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/policies', (c) => {
    try { return c.json(v7ContextBackup.context.listPolicies()); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/policies/:projectId', (c) => {
    try { return c.json(v7ContextBackup.context.getPolicy(c.req.param('projectId'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/policies', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.setPolicy(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/export', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json({ bundle: v7ContextBackup.context.exportBundle(parsed.body) }); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/audit', (c) => {
    try { return c.json(v7ContextBackup.context.audit(c.req.query())); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/diagnostics', (c) => {
    try { return c.json(v7ContextBackup.context.diagnostics()); } catch (error) { return v7CbError(c, error); }
  });

  // ---- C4 encrypted backup routes ------------------------------------------
  // Static paths are registered before '/backups/:id' so 'status', 'sources',
  // 'staging', 'security' and 'retention' can never be parsed as a backup id.
  app.get('/api/v1/v7/backups/status', (c) => {
    try { return c.json(v7ContextBackup.backups.status()); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups/sources', (c) => {
    try { return c.json(v7ContextBackup.backups.sources()); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups/security', (c) => {
    try { return c.json(v7ContextBackup.backups.security()); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/security', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.backups.setSecurity(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups/staging', (c) => {
    try { return c.json(v7ContextBackup.backups.listStaging()); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups/staging/:stagingId', (c) => {
    try { return c.json(v7ContextBackup.backups.getStaging(c.req.param('stagingId'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/staging/:stagingId/commit', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.backups.commit(c.req.param('stagingId'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/staging/:stagingId/discard', (c) => {
    try { return c.json(v7ContextBackup.backups.discardStaging(c.req.param('stagingId'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/retention/plan', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.backups.retentionPlan(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/retention/apply', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.backups.applyRetention(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups', (c) => {
    try { return c.json(v7ContextBackup.backups.list()); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.backups.create(parsed.body), 201); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups/:id', (c) => {
    try { return c.json(v7ContextBackup.backups.get(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/:id/verify', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.backups.verify(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/:id/preview', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.backups.preview(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/:id/stage', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.backups.stage(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });

  app.post('/api/v1/v7/hardware/profile', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json({ hardware: v7Runtime.setHardwareProfile(parsed.body.profile) }); } catch (error) { return v7ErrorResponse(c, error); }
  });

  // ---- V7 D1 Mission Control / morning report + C1 Night Shift -------------
  // Owner-only through the existing central auth gate: signed-out -> 401
  // auth/not-signed-in, signed-in non-owner -> 403 authz/route-not-wired (the
  // gate's explicit instance-owner fallthrough). The service itself is bound
  // to bootstrap.owner.id and only reads that owner's tenant; no caller actor/
  // owner/tenant is trusted. Night Shift actor is always the server-derived
  // 'owner' sentinel. `tick` only materialises expiry/dependency skips; the
  // additive `execute` route runs one bounded executor step (materialize the
  // controller's own dispatch decisions as real prompts) and never kills an
  // active prompt. `unknown-costs/:id/resolve` records an owner-verified
  // actual cost for an entry the controller recorded as UNKNOWN.
  const v7OrchError = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'v7/error';
    return c.json({ error: error?.message ?? 'v7 orchestration error', code }, v7OrchestrationErrorStatus(error));
  };
  const v7OrchQuery = (c) => {
    const query = { ...c.req.query() };
    for (const key of ['workspaceId', 'workspaceIds', 'workspace', 'workspaces',
      'projectId', 'projectIds', 'project', 'projects', 'agent', 'agentId', 'agentIds', 'agents',
      'state', 'states', 'priority', 'priorities', 'from', 'since', 'to', 'until']) {
      let values = null;
      try { values = c.req.queries?.(key) ?? null; } catch { values = null; }
      if (Array.isArray(values) && values.length > 1) {
        query[key] = values.flatMap((value) => String(value).split(',').map((part) => part.trim()).filter(Boolean));
      }
    }
    return query;
  };
  const v7OrchBody = async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return { ok: false };
    return parsed;
  };

  // V7 C1 follow-up: add the operator-facing approval context and the
  // authoritative `canDecide` capability to the w223 snapshot without editing
  // v7Orchestration/missionControl. Purely additive fields; if anything fails
  // the original snapshot is returned (and the UI offers no decision actions).
  const v7ApprovalDisplay = (row, context) => {
    const request = context && typeof context.request === 'object' ? context.request : {};
    return {
      impact: request.impact ?? null,
      estimatedCost: request.cost ?? null,
      alternatives: request.alternatives ?? null,
      rollback: request.rollback ?? null,
      environment: request.environment ?? null,
      operationDetail: request.operationDetail ?? null,
      binding: context?.binding ?? null,
      highImpact: context?.highImpact === true || approvalHighImpact(row.kind, request),
    };
  };
  const decorateV7MissionApprovals = (payload, authContext) => {
    try {
      const block = payload && payload.runtime && payload.runtime.approvals;
      if (!block || !Array.isArray(block.items)) return payload;
      const contexts = approvalContextMap();
      block.items = block.items.map((item) => {
        if (!item || typeof item.id !== 'string') return item;
        const row = db.prepare('SELECT id, kind, scope, scope_id, payload_hash, status, requested_by, expires_at FROM approvals WHERE id = ?').get(item.id);
        if (!row) return item;
        const context = contexts.get(item.id) ?? null;
        const capability = approvalCapability(row, context, authContext);
        const display = v7ApprovalDisplay(row, context);
        return {
          ...item,
          impact: display.impact,
          cost: display.estimatedCost,
          alternatives: display.alternatives,
          rollback: display.rollback,
          environment: display.environment,
          operationDetail: display.operationDetail,
          revision: display.binding?.revision ?? null,
          criterionHash: display.binding?.criterionHash ?? null,
          binding: display.binding,
          highImpact: display.highImpact,
          canDecide: capability.canDecide,
          decisionBlockedReason: capability.reason,
          contextRecorded: Boolean(context),
        };
      });
    } catch { /* additive decoration only: the v223 snapshot stays intact */ }
    return payload;
  };
  const decorateV7MorningDecisions = (report, authContext) => {
    try {
      const decisions = report && report.ownerDecisions;
      if (!decisions || !decisions.byUrgency || typeof decisions.byUrgency !== 'object') return report;
      const contexts = approvalContextMap();
      const decorate = (item) => {
        if (!item || typeof item.id !== 'string') return item;
        const row = db.prepare('SELECT id, kind, scope, scope_id, payload_hash, status, requested_by, expires_at FROM approvals WHERE id = ?').get(item.id);
        if (!row) return item;
        const context = contexts.get(item.id) ?? null;
        const capability = approvalCapability(row, context, authContext);
        const display = v7ApprovalDisplay(row, context);
        return {
          ...item,
          impact: display.impact,
          costDetail: display.estimatedCost,
          alternatives: display.alternatives,
          rollback: display.rollback,
          environment: display.environment,
          operationDetail: display.operationDetail,
          highImpact: display.highImpact,
          revision: display.binding?.revision ?? null,
          criterionHash: display.binding?.criterionHash ?? null,
          payloadHash: row.payload_hash,
          scope: row.scope,
          scopeId: row.scope_id,
          canDecide: capability.canDecide,
          decisionBlockedReason: capability.reason,
        };
      };
      for (const urgency of Object.keys(decisions.byUrgency)) {
        if (Array.isArray(decisions.byUrgency[urgency])) decisions.byUrgency[urgency] = decisions.byUrgency[urgency].map(decorate);
      }
    } catch { /* additive decoration only */ }
    return report;
  };

  app.get('/api/v1/v7/mission-control', (c) => {
    try { return c.json(decorateV7MissionApprovals(v7Orchestration.missionControl(v7OrchQuery(c)), c.get('authContext') ?? null)); } catch (error) { return v7OrchError(c, error); }
  });
  app.get('/api/v1/v7/morning-report', (c) => {
    try { return c.json(decorateV7MorningDecisions(v7Orchestration.morningReport(v7OrchQuery(c)), c.get('authContext') ?? null)); } catch (error) { return v7OrchError(c, error); }
  });
  app.get('/api/v1/v7/night-shift/status', (c) => {
    try { return c.json(v7Orchestration.nightShift.status()); } catch (error) { return v7OrchError(c, error); }
  });
  app.post('/api/v1/v7/night-shift/preview', async (c) => {
    const parsed = await v7OrchBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Orchestration.nightShift.preview(parsed.body)); } catch (error) { return v7OrchError(c, error); }
  });
  app.post('/api/v1/v7/night-shift/start', async (c) => {
    const parsed = await v7OrchBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Orchestration.nightShift.start(parsed.body)); } catch (error) { return v7OrchError(c, error); }
  });
  app.post('/api/v1/v7/night-shift/tick', async (c) => {
    const parsed = await v7OrchBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const result = v7Orchestration.nightShift.tick(parsed.body);
      // Acknowledge durable checkpoint signals: queued attempt prompts are
      // cancelled before they can start; running prompts are only marked
      // (never killed). Additive traceability; tick itself already succeeded.
      let executionAcks = null;
      try { executionAcks = nightShiftExecutor.acknowledgeSignals(); } catch { /* additive */ }
      return c.json(executionAcks ? { ...result, executionAcks } : result);
    } catch (error) { return v7OrchError(c, error); }
  });
  // V7 C1 controlled execution: one synchronous, transactional executor tick.
  // It only materialises what the persisted controller already chose via
  // dispatchNext() (window/open, stop/expiry, budget, parallelism, write
  // scopes, approvals and forbidden categories are all enforced there), using
  // the stable commandId ns:<sessionId>:<taskId>:<attempt>. No body actor,
  // owner or project is trusted. Default OFF in the background: explicit
  // owner call or autoRunNightShift=true.
  app.post('/api/v1/v7/night-shift/execute', async (c) => {
    const parsed = await v7OrchBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const source = parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body) ? parsed.body : {};
    if (source.limit !== undefined && (!Number.isInteger(source.limit) || source.limit < 1 || source.limit > 64)) {
      return c.json({ error: 'limit must be an integer between 1 and 64', code: 'nightshift/invalid-argument' }, 400);
    }
    try {
      return c.json(nightShiftExecutor.tick(source.limit === undefined ? {} : { limit: source.limit }));
    } catch (error) { return v7OrchError(c, error); }
  });
  app.post('/api/v1/v7/night-shift/stop', async (c) => {
    const parsed = await v7OrchBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const result = v7Orchestration.nightShift.stop(parsed.body);
      // The controller already persisted the stop flag BEFORE emitting any
      // checkpoint signal. Now cancel not-yet-started prompts and mark active
      // ones (never kill/abort a running prompt).
      let executionAcks = null;
      try { executionAcks = nightShiftExecutor.acknowledgeSignals(); } catch { /* additive */ }
      return c.json(executionAcks ? { ...result, executionAcks } : result);
    } catch (error) { return v7OrchError(c, error); }
  });
  app.post('/api/v1/v7/night-shift/resume', async (c) => {
    const parsed = await v7OrchBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Orchestration.nightShift.resume(parsed.body)); } catch (error) { return v7OrchError(c, error); }
  });
  app.post('/api/v1/v7/night-shift/reconcile', async (c) => {
    const parsed = await v7OrchBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Orchestration.nightShift.reconcile(parsed.body)); } catch (error) { return v7OrchError(c, error); }
  });
  app.post('/api/v1/v7/night-shift/decide', async (c) => {
    const parsed = await v7OrchBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Orchestration.nightShift.decide(parsed.body)); } catch (error) { return v7OrchError(c, error); }
  });
  // Resolve ONE unknown-cost entry recorded when a prompt outcome carried no
  // known actual cost. actualCostMinor must be a non-negative integer (the
  // pure controller validates and the owner resolves explicitly). Does not
  // dispatch anything: the next execute tick sees the unblocked budget.
  app.post('/api/v1/v7/night-shift/unknown-costs/:unknownId/resolve', async (c) => {
    const parsed = await v7OrchBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const source = parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body) ? parsed.body : {};
    try {
      return c.json(nightShiftExecutor.resolveUnknownCost(c.req.param('unknownId'), source.actualCostMinor));
    } catch (error) { return v7OrchError(c, error); }
  });

  // =========================================================================
  // V7 D3 — owner-managed mobile remote control HTTP surface.
  //
  // Every route below is on the central auth gate's owner-only branch
  // (signed-out 401, other signed-in accounts 403). The pure remote-control
  // core's scoped device credentials are NEVER owner session cookies and no
  // mobile network transport is mounted here: paired-phone requests, relay,
  // push and UI are NOT WIRED in this slice. See
  // docs/implementation/workstreams/v7-remote-wiring.md.
  // =========================================================================
  const v7RemoteNoStore = (c, payload, status = 200) => {
    c.header('cache-control', 'no-store');
    return c.json(payload, status);
  };
  // Owner command inbox: one in-flight owner execution per (device,
  // clientCommandId). A concurrent double click, a competing settle request or
  // a revoke arriving mid-execution is refused with 409 rather than racing the
  // prompt-creation commit. The lock is synchronous and released in finally.
  const v7RemoteCommandInboxInflight = new Set();
  const v7RemoteInboxLockKey = (deviceId, clientCommandId) => `${deviceId}\u0000${clientCommandId}`;
  const v7RemoteInboxBusyForDevice = (deviceId) => {
    for (const key of v7RemoteCommandInboxInflight) {
      if (key.startsWith(`${deviceId}\u0000`)) return true;
    }
    return false;
  };
  const v7RemoteOwner = (c) => {
    const context = c.get('authContext') ?? null;
    const userId = context?.principal?.userId ?? bootstrap.owner.id;
    let account = null;
    try { account = accountMigration.ensureAccountForUser(userId); } catch { account = null; }
    const accountId = context?.principal?.accountId ?? account?.id ?? null;
    return {
      context,
      userId,
      accountId,
      actorId: context ? `acct:${accountId}` : 'bootstrap-owner',
    };
  };
  const v7RemoteWithContext = (c, run) => {
    const context = c.get('authContext') ?? null;
    if (context) return v7RemoteRuntime.withAuthContext(context, run);
    // Auth-unconfigured legacy single-owner local mode (the session gate is
    // off): mirror the existing emergencyRoute contract with an explicit
    // legacy-owner context. With auth configured the gate already required a
    // live session, so an unauthenticated call never reaches this branch.
    let accountId = null;
    try { accountId = accountMigration.ensureAccountForUser(bootstrap.owner.id)?.id ?? null; } catch { accountId = null; }
    return v7RemoteRuntime.withAuthContext(
      { kind: 'legacy-owner', legacy: true, principal: { accountId } }, run);
  };
  const V7_REMOTE_ERROR_STATUS = Object.freeze({
    credential_invalid: 401,
    identity_unverified: 401,
    identity_verifier_missing: 401,
    credential_revoked: 403,
    credential_expired: 403,
    scope_denied: 403,
    scope_not_grantable: 403,
    scope_not_requested: 403,
    approval_out_of_scope: 403,
    approval_scope_required: 403,
    approval_scope_without_permission: 403,
    desktop_actor_mismatch: 403,
    identity_mismatch: 403,
    device_mismatch: 403,
    strong_confirmation_required: 403,
    strong_confirmation_invalid: 403,
    strong_confirmation_stale: 403,
    strong_confirmation_verifier_missing: 403,
    pairing_not_found: 404,
    credential_not_found: 404,
    device_not_found: 404,
    connection_not_found: 404,
    command_not_found: 404,
    pairing_already_claimed: 409,
    pairing_already_confirmed: 409,
    pairing_locked: 423,
    client_command_id_conflict: 409,
    command_already_settled: 409,
    pairing_expired: 410,
    pairing_cancelled: 410,
    pairing_not_cancellable: 409,
    rate_limited: 429,
    receipt_required: 400,
    sequence_invalid: 400,
    command_expired: 409,
    command_not_executable: 409,
    command_device_inactive: 409,
    command_scope_denied: 403,
    command_execution_in_progress: 409,
    command_confirmation_required: 400,
    command_project_required: 400,
    command_project_not_found: 404,
    command_project_workspace_mismatch: 409,
    command_prompt_invalid: 400,
    command_prompt_too_long: 400,
    command_reject_reason_required: 400,
    command_reject_reason_too_long: 400,
  });
  const v7RemoteError = (c, error) => {
    if (error instanceof V7RemoteRuntimeError || error?.name === 'V7RemoteRuntimeError') {
      return v7RemoteNoStore(c, { error: error.message, code: error.code },
        Number.isInteger(error.status) ? error.status : 400);
    }
    if (error?.name === 'RemoteControlError') {
      const status = V7_REMOTE_ERROR_STATUS[error.code] ?? 400;
      if (status === 429 && Number.isFinite(error.details?.retryAfterMs)) {
        c.header('retry-after', String(Math.max(1, Math.ceil(error.details.retryAfterMs / 1000))));
      }
      return v7RemoteNoStore(c, {
        error: typeof error.message === 'string' ? error.message : 'remote control request rejected',
        code: error.code,
        ...(error.details && typeof error.details === 'object' ? { details: error.details } : {}),
      }, status);
    }
    return v7RemoteNoStore(c, { error: 'remote control request failed', code: 'remote/error' }, 500);
  };

  app.get('/api/v1/remote-control/status', (c) => {
    try { return v7RemoteNoStore(c, v7RemoteRuntime.status()); } catch (error) { return v7RemoteError(c, error); }
  });
  app.get('/api/v1/remote-control/scopes', (c) => {
    try {
      return v7RemoteNoStore(c, {
        scopes: v7RemoteRuntime.scopes.grantable,
        descriptions: v7RemoteRuntime.scopes.descriptions,
        fullAdminGrantable: false,
        emergencyStopMapsTo: v7RemoteRuntime.emergencyControls,
      });
    } catch (error) { return v7RemoteError(c, error); }
  });

  // --- pairing: desktop creates a short-lived single-use challenge ----------
  app.post('/api/v1/remote-control/pairings', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const owner = v7RemoteOwner(c);
      const pairing = v7RemoteRuntime.service.beginPairing({
        desktopUserId: owner.userId,
        desktopActorId: owner.actorId,
        scopes: parsed.body.scopes,
        label: parsed.body.label,
      });
      return v7RemoteNoStore(c, {
        pairing,
        delivery: 'show-once: the QR payload and manual code are ephemeral single-use challenges and cannot be retrieved again',
      }, 201);
    } catch (error) { return v7RemoteError(c, error); }
  });
  app.get('/api/v1/remote-control/pairings', (c) => {
    try {
      const owner = v7RemoteOwner(c);
      const pairings = v7RemoteRuntime.service.listPendingPairings({ desktopActorId: owner.actorId });
      return v7RemoteNoStore(c, { pairings, count: pairings.length });
    } catch (error) { return v7RemoteError(c, error); }
  });
  app.get('/api/v1/remote-control/pairings/:pairingId', (c) => {
    try {
      const owner = v7RemoteOwner(c);
      const pairing = v7RemoteRuntime.service.getPairing(c.req.param('pairingId'));
      if (pairing.desktopActorId !== owner.actorId) {
        return v7RemoteNoStore(c, { error: 'Unknown pairing challenge.', code: 'pairing_not_found' }, 404);
      }
      return v7RemoteNoStore(c, { pairing });
    } catch (error) { return v7RemoteError(c, error); }
  });
  app.post('/api/v1/remote-control/pairings/:pairingId/cancel', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const owner = v7RemoteOwner(c);
      const pairing = v7RemoteRuntime.service.cancelPairing({
        pairingId: c.req.param('pairingId'), desktopActorId: owner.actorId,
      });
      return v7RemoteNoStore(c, { pairing });
    } catch (error) { return v7RemoteError(c, error); }
  });

  // The mobile proof is submitted through the owner-authenticated desktop
  // bridge in this slice (no mobile IdP/transport is mounted). The verified
  // identity is derived server-side from the owner session; body-supplied
  // identity fields are ignored by construction and a missing session fails
  // closed in the injected verifyIdentity port.
  app.post('/api/v1/remote-control/pairings/:pairingId/claim', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const owner = v7RemoteOwner(c);
      const pairingId = c.req.param('pairingId');
      const body = parsed.body;
      const proof = {};
      if (typeof body.qrPayload === 'string' && body.qrPayload) proof.qrPayload = body.qrPayload;
      else if (typeof body.manualCode === 'string' && body.manualCode) proof.manualCode = body.manualCode;
      else return v7RemoteNoStore(c, { error: 'Provide exactly one pairing proof: qrPayload or manualCode.', code: 'invalid_input' }, 400);
      if (!owner.accountId) {
        return v7RemoteNoStore(c, { error: 'No authenticated owner account is available to verify this claim.', code: 'identity_unverified' }, 401);
      }
      const identity = { bridge: 'desktop-owner-session', accountId: owner.accountId };
      const claimed = v7RemoteWithContext(c, () => v7RemoteRuntime.service.claimPairing({
        ...proof,
        pairingId,
        identity,
        device: body.device,
        clientKey: `owner:${owner.accountId}`,
      }));
      if (claimed.pairingId !== pairingId) {
        return v7RemoteNoStore(c, { error: 'The pairing proof belongs to a different challenge.', code: 'pairing_not_found' }, 404);
      }
      return v7RemoteNoStore(c, { claim: claimed });
    } catch (error) { return v7RemoteError(c, error); }
  });

  // Desktop confirmation. The actor is derived from the authenticated owner
  // session (never from the body); claimed device fingerprint and identity
  // subject must be echoed by the desktop. The raw credential is returned once.
  app.post('/api/v1/remote-control/pairings/:pairingId/confirm', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const owner = v7RemoteOwner(c);
      const body = parsed.body;
      // V7 D3 mobile transport: when the pairing challenge was claimed by a
      // real phone (not the owner-bridged desktop claim form), the one-time raw
      // credential is delivered to that phone's claim session instead of this
      // desktop response. Fail closed before confirming if the mobile sidecar
      // state is unreadable, so a credential cannot be issued into limbo.
      const pairingId = c.req.param('pairingId');
      let deliverToPhone = false;
      try { deliverToPhone = v7RemoteMobile.hasAwaitingClaim(pairingId); }
      catch (error) { return v7RemoteError(c, error); }
      const confirmation = v7RemoteRuntime.service.confirmPairing({
        pairingId,
        desktopActorId: owner.actorId,
        deviceFingerprint: body.deviceFingerprint,
        identitySubject: body.identitySubject,
        scopes: body.scopes,
        approvalScopeIds: body.approvalScopeIds,
        label: body.label,
      });
      if (deliverToPhone) {
        let delivered = null;
        try { delivered = v7RemoteMobile.deliverCredential(confirmation); }
        catch (error) {
          // The core confirm is already journaled and irreversible: return the
          // one-time credential to the owner exactly as in the pre-transport
          // contract rather than losing it, and say the phone pickup failed.
          return v7RemoteNoStore(c, {
            pairing: confirmation,
            mobileDelivery: { mobileClaim: false, deliveryFailed: true, code: error?.code ?? 'mobile_delivery_failed' },
            delivery: 'show-once: mobile pickup failed; the device credential is returned once to this owner response and never stored raw',
          });
        }
        if (delivered?.mobileClaim) {
          const { credential: _phoneCredential, ...withoutCredential } = confirmation;
          return v7RemoteNoStore(c, {
            pairing: { ...withoutCredential, credentialDeliveredTo: 'claiming_phone_once' },
            mobileDelivery: { mobileClaim: true, pickup: 'pending_phone_collection', expiresAt: delivered.expiresAt },
            delivery: 'show-once: the device credential was delivered to the claiming phone exactly once through its short-lived claim session; it is not shown to the desktop',
          });
        }
      }
      return v7RemoteNoStore(c, {
        pairing: confirmation,
        delivery: 'show-once: the device credential is returned once and never stored raw',
      });
    } catch (error) { return v7RemoteError(c, error); }
  });

  // --- paired devices / credentials -----------------------------------------
  app.get('/api/v1/remote-control/devices', (c) => {
    try {
      const includeRevokedRaw = c.req.query('includeRevoked');
      const includeRevoked = !(includeRevokedRaw === '0' || includeRevokedRaw === 'false');
      const devices = v7RemoteRuntime.service.listDevices({ includeRevoked });
      return v7RemoteNoStore(c, { devices, count: devices.length, includeRevoked });
    } catch (error) { return v7RemoteError(c, error); }
  });
  app.get('/api/v1/remote-control/devices/:deviceId', (c) => {
    try {
      const deviceId = c.req.param('deviceId');
      const device = v7RemoteRuntime.service.listDevices({ includeRevoked: true }).find((row) => row.deviceId === deviceId);
      if (!device) return v7RemoteNoStore(c, { error: 'Unknown paired device.', code: 'device_not_found' }, 404);
      return v7RemoteNoStore(c, { device });
    } catch (error) { return v7RemoteError(c, error); }
  });
  app.post('/api/v1/remote-control/devices/:deviceId/revoke', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const owner = v7RemoteOwner(c);
      const deviceId = c.req.param('deviceId');
      if (v7RemoteInboxBusyForDevice(deviceId)) {
        return v7RemoteNoStore(c, { error: 'An owner command execution for this device is in progress; retry the revocation after it settles.', code: 'command_execution_in_progress' }, 409);
      }
      const result = v7RemoteRuntime.service.revokeDevice({
        deviceId, by: owner.actorId, reason: parsed.body.reason,
      });
      return v7RemoteNoStore(c, { revocation: result });
    } catch (error) { return v7RemoteError(c, error); }
  });
  app.get('/api/v1/remote-control/credentials/:credentialId', (c) => {
    try { return v7RemoteNoStore(c, { credential: v7RemoteRuntime.service.getCredentialView(c.req.param('credentialId')) }); }
    catch (error) { return v7RemoteError(c, error); }
  });
  app.post('/api/v1/remote-control/credentials/:credentialId/revoke', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const owner = v7RemoteOwner(c);
      const credentialId = c.req.param('credentialId');
      let credentialRow = null;
      try {
        credentialRow = v7RemoteRuntime.service.listDevices({ includeRevoked: true })
          .find((row) => row.credentialId === credentialId) ?? null;
      } catch { credentialRow = null; }
      if (credentialRow && v7RemoteInboxBusyForDevice(credentialRow.deviceId)) {
        return v7RemoteNoStore(c, { error: 'An owner command execution for this device is in progress; retry the revocation after it settles.', code: 'command_execution_in_progress' }, 409);
      }
      const revocation = v7RemoteRuntime.service.revokeCredential({
        credentialId, by: owner.actorId, reason: parsed.body.reason,
      });
      return v7RemoteNoStore(c, { revocation });
    } catch (error) { return v7RemoteError(c, error); }
  });

  // --- commands: host-side inspection + explicit host receipt ---------------
  // Owner command inbox: the owner sees pending mobile submit_prompt commands
  // with device, scope, redacted prompt text, expiry and an owner-chosen
  // project. Execute once creates ONE real prompt through the existing owner
  // POST /api/v1/prompts route in-process (same validation, transaction,
  // conversation/prompt_runs semantics and scheduler.kick as a desktop
  // submit), then records the host receipt via acknowledgeCommand. Nothing is
  // executable after it is settled/expired/revoked; approve_scoped and
  // emergency_stop stay in their existing dedicated flows.
  const v7RemoteOwnerProjects = (c) => {
    try {
      const owner = v7RemoteOwner(c);
      const rows = db.prepare(`SELECT p.id, p.name, p.workspace_id AS workspaceId, w.name AS workspaceName
        FROM projects p JOIN workspaces w ON w.id = p.workspace_id
        JOIN organizations o ON o.id = w.org_id
        WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = ? AND u.tenant_id = o.tenant_id)
        ORDER BY p.created_at DESC, p.rowid DESC`).all(owner.userId);
      return rows.map((row) => ({
        id: row.id, name: row.name,
        workspaceId: row.workspaceId ?? null, workspaceName: row.workspaceName ?? null,
      }));
    } catch { return []; }
  };
  const v7RemoteInboxView = (c) => ({
    ...v7RemoteRuntime.listCommandInbox(),
    projects: v7RemoteOwnerProjects(c),
  });
  const v7RemoteInboxError = (c, status, code, error, extra = {}) =>
    v7RemoteNoStore(c, { error, code, ...extra }, status);

  app.get('/api/v1/remote-control/command-inbox', (c) => {
    try { return v7RemoteNoStore(c, v7RemoteInboxView(c)); }
    catch (error) { return v7RemoteError(c, error); }
  });

  app.get('/api/v1/remote-control/commands', (c) => {
    try {
      const deviceId = c.req.query('deviceId');
      const rawLimit = c.req.query('limit');
      let limit = 200;
      if (rawLimit !== undefined) {
        const parsed = Number(rawLimit);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 5000) {
          return v7RemoteNoStore(c, { error: 'limit must be an integer between 0 and 5000', code: 'invalid_input' }, 400);
        }
        limit = parsed;
      }
      const all = v7RemoteRuntime.service.listCommands(deviceId ? { deviceId } : {});
      const commands = limit === 0 ? [] : all.slice(-limit);
      return v7RemoteNoStore(c, { commands, count: commands.length, total: all.length, inbox: v7RemoteInboxView(c) });
    } catch (error) { return v7RemoteError(c, error); }
  });
  app.post('/api/v1/remote-control/commands/:clientCommandId/ack', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const body = parsed.body;
      if (typeof body.deviceId !== 'string' || !body.deviceId) {
        return v7RemoteNoStore(c, { error: 'deviceId is required to acknowledge a command.', code: 'invalid_input' }, 400);
      }
      if (v7RemoteCommandInboxInflight.has(v7RemoteInboxLockKey(body.deviceId, c.req.param('clientCommandId')))) {
        return v7RemoteNoStore(c, { error: 'An owner command execution is in progress for this command; wait for it to settle.', code: 'command_execution_in_progress' }, 409);
      }
      const command = v7RemoteRuntime.service.acknowledgeCommand({
        deviceId: body.deviceId,
        clientCommandId: c.req.param('clientCommandId'),
        outcome: body.outcome,
        receipt: body.receipt,
        detail: body.detail,
      });
      return v7RemoteNoStore(c, { command });
    } catch (error) { return v7RemoteError(c, error); }
  });

  app.post('/api/v1/remote-control/command-inbox/:deviceId/:clientCommandId/execute', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const deviceId = c.req.param('deviceId');
    const clientCommandId = c.req.param('clientCommandId');
    const lockKey = v7RemoteInboxLockKey(deviceId, clientCommandId);
    try {
      const body = parsed.body;
      if (body.confirm !== true) {
        return v7RemoteInboxError(c, 400, 'command_confirmation_required',
          'Execute once requires confirm:true after the owner confirmation. No prompt was created.');
      }
      const record = v7RemoteRuntime.service.listCommands({ deviceId })
        .find((item) => item.clientCommandId === clientCommandId) ?? null;
      if (!record) return v7RemoteInboxError(c, 404, 'command_not_found', 'No command exists for this device and clientCommandId.');
      if (record.kind !== 'submit_prompt') {
        return v7RemoteInboxError(c, 409, 'command_not_executable',
          'Only submit_prompt commands can be executed from the owner inbox; approve_scoped and emergency_stop use their dedicated flow.');
      }
      if (record.status !== 'pending') {
        return v7RemoteInboxError(c, 409, 'command_already_settled',
          `This command is already settled as ${record.status}; it cannot be executed again.`, { status: record.status });
      }
      if (v7RemoteCommandInboxInflight.has(lockKey)) {
        return v7RemoteInboxError(c, 409, 'command_execution_in_progress',
          'An owner execution for this command is already in progress.');
      }
      const entry = v7RemoteRuntime.commandInboxEntry({ deviceId, clientCommandId });
      if (!entry) return v7RemoteInboxError(c, 404, 'command_not_found', 'No command exists for this device and clientCommandId.');
      if (entry.blocker === 'command_expired') {
        return v7RemoteInboxError(c, 409, 'command_expired',
          'This command is past its execution expiry; no prompt was created.', { expiresAt: entry.expiresAt });
      }
      if (entry.blocker === 'prompt_invalid') {
        return v7RemoteInboxError(c, 400, 'command_prompt_invalid',
          'The stored command prompt is empty or invalid; no prompt was created.');
      }
      if (entry.blocker === 'prompt_too_long') {
        return v7RemoteInboxError(c, 400, 'command_prompt_too_long',
          `The stored command prompt exceeds the ${v7RemoteRuntime.commandInboxPolicy.maxPromptChars}-character limit; no prompt was created.`,
          { maxPromptChars: v7RemoteRuntime.commandInboxPolicy.maxPromptChars, promptLength: entry.promptLength });
      }
      if (entry.blocker === 'device_inactive') {
        return v7RemoteInboxError(c, 409, 'command_device_inactive',
          'The paired device no longer has an active credential; it cannot execute. The command is still pending and can be rejected.',
          { deviceState: entry.device.state });
      }
      if (entry.blocker === 'scope_denied') {
        return v7RemoteInboxError(c, 403, 'command_scope_denied',
          'The paired device no longer holds the submit_prompts scope; it cannot execute.');
      }
      if (!entry.executable) {
        return v7RemoteInboxError(c, 409, 'command_not_executable',
          'This command is not executable from the owner inbox.', { blocker: entry.blocker });
      }

      const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
      if (!projectId) {
        return v7RemoteInboxError(c, 400, 'command_project_required',
          'projectId is required: the owner chooses the explicit target project for this command.');
      }
      const owner = v7RemoteOwner(c);
      const project = db.prepare(`SELECT p.id, p.name, p.workspace_id AS workspaceId
        FROM projects p JOIN workspaces w ON w.id = p.workspace_id
        JOIN organizations o ON o.id = w.org_id
        WHERE p.id = ? AND EXISTS (SELECT 1 FROM users u WHERE u.id = ? AND u.tenant_id = o.tenant_id)
        LIMIT 1`).get(projectId, owner.userId) ?? null;
      if (!project) {
        return v7RemoteInboxError(c, 404, 'command_project_not_found',
          'The target project does not exist in the owner tenant; no prompt was created.');
      }
      if (body.workspaceId !== undefined && body.workspaceId !== null && body.workspaceId !== ''
        && String(body.workspaceId) !== project.workspaceId) {
        return v7RemoteInboxError(c, 409, 'command_project_workspace_mismatch',
          'The supplied workspaceId does not match the target project workspace; no prompt was created.');
      }

      // Only the one in-flight owner execution for this command may proceed.
      v7RemoteCommandInboxInflight.add(lockKey);
      try {
        const promptCommandId = v7CommandInboxPromptCommandId(deviceId, clientCommandId);
        // Recovery path: if a previous attempt committed the prompt but could
        // not record the receipt (crash or ack failure), the stable commandId
        // finds that one prompt and the retry only records the receipt. This
        // is also what makes a retry with a different requested project safe:
        // it settles the already-created prompt instead of creating another.
        let promptRow = db.prepare(`SELECT id, project_id, conversation_id, status, position, prompt_text
          FROM prompt_runs WHERE json_extract(COALESCE(metadata_json, '{}'), '$.commandId') = ?
          ORDER BY rowid ASC LIMIT 1`).get(promptCommandId) ?? null;
        let promptResult = null;
        let idempotent = Boolean(promptRow);
        if (promptRow && promptRow.prompt_text !== entry.promptText) {
          return v7RemoteInboxError(c, 409, 'command_prompt_conflict',
            'An existing prompt with this command idempotency key has different text; refusing to create or settle anything.');
        }
        if (!promptRow) {
          // Same route the owner desktop UI uses: same validation, transaction,
          // conversation + prompt_runs + metadata, goal/attachment handling and
          // scheduler.kick. Only the prompt text/project/stable commandId are
          // forwarded — never the raw mobile payload or a caller-supplied actor.
          const headers = { 'content-type': 'application/json' };
          for (const name of ['cookie', 'authorization', 'x-shall-token']) {
            const value = c.req.header(name);
            if (value) headers[name] = value;
          }
          const res = await app.request('http://localhost/api/v1/prompts', {
            method: 'POST', headers,
            body: JSON.stringify({ promptText: entry.promptText, projectId, commandId: promptCommandId }),
          });
          const data = await res.json().catch(() => null);
          if (res.status !== 200 && res.status !== 201) {
            const status = Number.isInteger(res.status) && res.status >= 400 && res.status < 500 ? res.status : 502;
            return v7RemoteNoStore(c, {
              error: (data && typeof data.error === 'string'
                ? data.error : 'Prompt creation failed; the command remains pending with no receipt.'),
              code: (data && typeof data.code === 'string'
                ? data.code : `prompt_create_http_${res.status}`),
              command: record, promptCreated: false, settled: false,
            }, status);
          }
          if (!data || typeof data.id !== 'string' || !data.id) {
            return v7RemoteNoStore(c, {
              error: 'Prompt creation returned an unexpected payload; the command remains pending with no receipt.',
              code: 'prompt_create_unexpected_response', command: record, promptCreated: false, settled: false,
            }, 502);
          }
          promptResult = data;
          promptRow = db.prepare('SELECT id, project_id, conversation_id, status, position, prompt_text FROM prompt_runs WHERE id = ?')
            .get(data.id) ?? null;
          if (!promptRow) {
            return v7RemoteNoStore(c, {
              error: 'The prompt response did not resolve to a stored prompt; the command remains pending with no receipt.',
              code: 'prompt_create_not_committed', command: record, promptCreated: false, settled: false,
            }, 502);
          }
          idempotent = data.idempotent === true || res.status === 200;
        }
        const promptProject = promptRow.project_id === project.id ? project
          : db.prepare('SELECT id, name, workspace_id AS workspaceId FROM projects WHERE id = ?')
            .get(promptRow.project_id) ?? project;
        const nowIso = new Date(v7NowFn()).toISOString();
        const receipt = {
          kind: 'prompt_created',
          summary: `Prompt ${promptRow.id} created in project ${promptRow.project_id}`,
          status: promptRow.status ?? null,
          promptId: promptRow.id,
          projectId: promptRow.project_id,
          workspaceId: promptProject.workspaceId ?? null,
          conversationId: promptRow.conversation_id ?? null,
          promptCommandId,
          queuePosition: promptResult && promptResult.queuePosition !== undefined ? promptResult.queuePosition : null,
          source: 'owner_command_inbox',
          executedBy: owner.actorId,
          executedAt: nowIso,
        };
        const settled = v7RemoteRuntime.service.acknowledgeCommand({
          deviceId, clientCommandId, outcome: 'executed', receipt,
        });
        return v7RemoteNoStore(c, {
          command: settled,
          receipt: settled.receipt,
          prompt: {
            id: promptRow.id, projectId: promptRow.project_id,
            workspaceId: promptProject.workspaceId ?? null,
            conversationId: promptRow.conversation_id ?? null,
            status: promptRow.status ?? null,
            queuePosition: promptResult && promptResult.queuePosition !== undefined ? promptResult.queuePosition : null,
          },
          idempotent,
        });
      } finally {
        v7RemoteCommandInboxInflight.delete(lockKey);
      }
    } catch (error) { return v7RemoteError(c, error); }
  });

  app.post('/api/v1/remote-control/command-inbox/:deviceId/:clientCommandId/reject', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const deviceId = c.req.param('deviceId');
    const clientCommandId = c.req.param('clientCommandId');
    const lockKey = v7RemoteInboxLockKey(deviceId, clientCommandId);
    try {
      const reason = typeof parsed.body.reason === 'string' ? parsed.body.reason.trim() : '';
      if (!reason) {
        return v7RemoteInboxError(c, 400, 'command_reject_reason_required',
          'A non-empty rejection reason is required; no command was changed.');
      }
      if (reason.length > 400) {
        return v7RemoteInboxError(c, 400, 'command_reject_reason_too_long',
          'The rejection reason must be at most 400 characters; no command was changed.');
      }
      const record = v7RemoteRuntime.service.listCommands({ deviceId })
        .find((item) => item.clientCommandId === clientCommandId) ?? null;
      if (!record) return v7RemoteInboxError(c, 404, 'command_not_found', 'No command exists for this device and clientCommandId.');
      if (record.kind !== 'submit_prompt') {
        return v7RemoteInboxError(c, 409, 'command_not_executable',
          'Only submit_prompt commands can be rejected from the owner inbox; approve_scoped and emergency_stop use their dedicated flow.');
      }
      if (record.status !== 'pending') {
        return v7RemoteInboxError(c, 409, 'command_already_settled',
          `This command is already settled as ${record.status}; it cannot be rejected again.`, { status: record.status });
      }
      if (v7RemoteCommandInboxInflight.has(lockKey)) {
        return v7RemoteInboxError(c, 409, 'command_execution_in_progress',
          'An owner execution for this command is already in progress; it cannot be rejected concurrently.');
      }
      const owner = v7RemoteOwner(c);
      const nowIso = new Date(v7NowFn()).toISOString();
      const receipt = {
        kind: 'command_rejected',
        summary: `Rejected by owner: ${reason}`.slice(0, 400),
        status: 'rejected',
        outcome: 'rejected',
        executed: false,
        reason,
        rejectedBy: owner.actorId,
        rejectedAt: nowIso,
      };
      const settled = v7RemoteRuntime.service.acknowledgeCommand({
        deviceId, clientCommandId, outcome: 'rejected', receipt, detail: reason,
      });
      return v7RemoteNoStore(c, { command: settled, receipt: settled.receipt });
    } catch (error) { return v7RemoteError(c, error); }
  });

  // --- strong confirmation ticket for a high-impact approval ----------------
  // An owner-authenticated POST is the stronger-confirmation act in this
  // slice; it yields a short-lived single-use proof accepted by the injected
  // verifyStrongConfirmation port. No real passkey/WebAuthn crypto is claimed.
  app.post('/api/v1/remote-control/strong-confirmations', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const ticket = v7RemoteRuntime.issueStrongConfirmation({
        method: parsed.body.method,
        credentialId: parsed.body.credentialId,
      });
      return v7RemoteNoStore(c, ticket, 201);
    } catch (error) { return v7RemoteError(c, error); }
  });

  // --- redacted audit, events, snapshot and Travel Mode readiness -----------
  app.get('/api/v1/remote-control/audit', (c) => {
    try {
      const rawLimit = c.req.query('limit');
      let limit = 200;
      if (rawLimit !== undefined) {
        const parsed = Number(rawLimit);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 2000) {
          return v7RemoteNoStore(c, { error: 'limit must be an integer between 0 and 2000', code: 'invalid_input' }, 400);
        }
        limit = parsed;
      }
      const entries = v7RemoteRuntime.service.getAuditLog({ limit });
      return v7RemoteNoStore(c, { entries, count: entries.length });
    } catch (error) { return v7RemoteError(c, error); }
  });
  app.post('/api/v1/remote-control/events', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const event = v7RemoteRuntime.service.publishEvent({ type: parsed.body.type, payload: parsed.body.payload });
      return v7RemoteNoStore(c, { event }, 201);
    } catch (error) { return v7RemoteError(c, error); }
  });
  app.post('/api/v1/remote-control/snapshot/refresh', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return v7RemoteNoStore(c, v7RemoteRuntime.refreshSafeSnapshot()); }
    catch (error) { return v7RemoteError(c, error); }
  });
  app.post('/api/v1/remote-control/sweep', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return v7RemoteNoStore(c, { sweep: v7RemoteRuntime.service.sweepExpired() }); }
    catch (error) { return v7RemoteError(c, error); }
  });
  app.get('/api/v1/remote-control/travel-readiness', (c) => {
    try { return v7RemoteNoStore(c, v7RemoteRuntime.travelReadiness()); }
    catch (error) { return v7RemoteError(c, error); }
  });

  // =========================================================================
  // V7 D3 — paired-device mobile transport (phone page + /api/v1/remote-mobile).
  //
  // These paths are public to the OWNER session gate because a phone has no
  // owner cookie: every non-pairing route below authenticates ONLY its own
  // device bearer credential (never a cookie), and every pairing route
  // authenticates ONLY an ephemeral claim-session token / single-use proof.
  // Scope enforcement and state live in the same journaled runtime.service as
  // the desktop API. See docs/implementation/workstreams/v7-mobile-transport.md.
  // =========================================================================
  const v7MobileNoStore = (c, payload, status = 200) => {
    c.header('cache-control', 'no-store');
    return c.json(payload, status);
  };
  const v7MobileError = (c, error) => {
    if (error instanceof RemoteMobileError || error?.name === 'RemoteMobileError') {
      return v7MobileNoStore(c, {
        error: error.message, code: error.code,
        ...(error.details && typeof error.details === 'object' ? { details: error.details } : {}),
      }, Number.isInteger(error.status) ? error.status : 400);
    }
    return v7RemoteError(c, error);
  };
  const v7MobileBearer = (c) => {
    const header = c.req.header('authorization') ?? '';
    const match = /^Bearer\s+(\S{1,500})$/i.exec(header.trim());
    if (!match) {
      throw new RemoteMobileError('mobile_credential_required',
        'A paired-device credential is required in the Authorization: Bearer header.', 401);
    }
    return match[1];
  };
  const v7MobileClaimToken = (c) => {
    const header = c.req.header('authorization') ?? '';
    const match = /^Bearer\s+(\S{1,500})$/i.exec(header.trim());
    if (!match) {
      throw new RemoteMobileError('pairing_session_token_required',
        'The pairing claim-session token is required in Authorization: Bearer.', 401);
    }
    return match[1];
  };
  // Trustworthy-ish local client key for the pure core's pairing rate limiter:
  // the actual socket address when available (never a caller-supplied header).
  const v7MobileClientKey = (c) => {
    const address = c.env?.incoming?.socket?.remoteAddress;
    return `ip:${typeof address === 'string' && address ? address : 'loopback'}`;
  };

  app.get('/api/v1/remote-mobile/status', (c) => {
    try { return v7MobileNoStore(c, v7RemoteMobile.status()); } catch (error) { return v7MobileError(c, error); }
  });
  app.post('/api/v1/remote-mobile/pairings/claim', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      return v7MobileNoStore(c, v7RemoteMobile.claim({ body: parsed.body, clientKey: v7MobileClientKey(c) }));
    } catch (error) { return v7MobileError(c, error); }
  });
  app.get('/api/v1/remote-mobile/pairings/session', (c) => {
    try { return v7MobileNoStore(c, v7RemoteMobile.sessionStatus({ token: v7MobileClaimToken(c) })); }
    catch (error) { return v7MobileError(c, error); }
  });
  app.post('/api/v1/remote-mobile/pairings/collect', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return v7MobileNoStore(c, v7RemoteMobile.collect({ token: v7MobileClaimToken(c) })); }
    catch (error) { return v7MobileError(c, error); }
  });
  app.delete('/api/v1/remote-mobile/pairings/session', (c) => {
    try { return v7MobileNoStore(c, v7RemoteMobile.abandon({ token: v7MobileClaimToken(c) })); }
    catch (error) { return v7MobileError(c, error); }
  });

  app.post('/api/v1/remote-mobile/session', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      return v7MobileNoStore(c, v7RemoteMobile.openSession({
        credential: v7MobileBearer(c), connectionId: parsed.body.connectionId,
      }));
    } catch (error) { return v7MobileError(c, error); }
  });
  app.get('/api/v1/remote-mobile/session', (c) => {
    try {
      return v7MobileNoStore(c, v7RemoteMobile.getSession({
        credential: v7MobileBearer(c), connectionId: c.req.query('connectionId'),
      }));
    } catch (error) { return v7MobileError(c, error); }
  });
  app.delete('/api/v1/remote-mobile/session', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      return v7MobileNoStore(c, v7RemoteMobile.closeSession({
        credential: v7MobileBearer(c), connectionId: parsed.body.connectionId,
      }));
    } catch (error) { return v7MobileError(c, error); }
  });

  app.post('/api/v1/remote-mobile/sync', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      return v7MobileNoStore(c, v7RemoteMobile.sync({
        credential: v7MobileBearer(c), connectionId: parsed.body.connectionId, lastAckSeq: parsed.body.lastAckSeq,
      }));
    } catch (error) { return v7MobileError(c, error); }
  });
  app.get('/api/v1/remote-mobile/snapshot', (c) => {
    try {
      return v7MobileNoStore(c, v7RemoteMobile.snapshot({
        credential: v7MobileBearer(c), connectionId: c.req.query('connectionId'),
        refresh: c.req.query('refresh') === '1' || c.req.query('refresh') === 'true',
      }));
    } catch (error) { return v7MobileError(c, error); }
  });
  app.post('/api/v1/remote-mobile/events/ack', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      return v7MobileNoStore(c, v7RemoteMobile.ackEvents({
        credential: v7MobileBearer(c), connectionId: parsed.body.connectionId, seq: parsed.body.seq,
      }));
    } catch (error) { return v7MobileError(c, error); }
  });

  app.post('/api/v1/remote-mobile/commands', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      return v7MobileNoStore(c, v7RemoteMobile.submitCommand({
        credential: v7MobileBearer(c), connectionId: parsed.body.connectionId,
        clientCommandId: parsed.body.clientCommandId, kind: parsed.body.kind,
        payload: parsed.body.payload, confirmation: parsed.body.confirmation,
      }));
    } catch (error) { return v7MobileError(c, error); }
  });
  app.get('/api/v1/remote-mobile/commands', (c) => {
    try {
      return v7MobileNoStore(c, v7RemoteMobile.listCommands({
        credential: v7MobileBearer(c), connectionId: c.req.query('connectionId'),
        clientCommandId: c.req.query('clientCommandId'),
      }));
    } catch (error) { return v7MobileError(c, error); }
  });
  app.post('/api/v1/remote-mobile/emergency-stop', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      return v7MobileNoStore(c, v7RemoteMobile.emergencyStop({
        credential: v7MobileBearer(c), connectionId: parsed.body.connectionId,
        clientCommandId: parsed.body.clientCommandId, scope: parsed.body.scope,
      }));
    } catch (error) { return v7MobileError(c, error); }
  });
  app.get('/api/v1/remote-mobile/travel-readiness', (c) => {
    try {
      return v7MobileNoStore(c, v7RemoteMobile.travelReadiness({
        credential: v7MobileBearer(c), connectionId: c.req.query('connectionId'),
      }));
    } catch (error) { return v7MobileError(c, error); }
  });

  // =========================================================================
  // V7 B2 (provider inventory/routing) + B3 (Auto Team) owner HTTP surface.
  //
  // Every route is on the central auth gate's owner-only branch: with auth
  // configured signed-out is 401 auth/not-signed-in and a signed-in non-owner
  // is 403 authz/route-not-wired. No body actor/owner/tenant is trusted except
  // the documented `editor` label, which only ever marks a non-owner planning
  // edit (it can never change an envelope or workflow refs).
  //
  // These endpoints are PLANNING surfaces only: routing decisions are
  // read-only and never call/charge/mutate a provider; Auto Team assignment
  // and ownership/handoff records never dispatch or delegate actual work.
  // Durable state lives in `v7.routing.state.v1` and `v7.team.state.v1`
  // (existing workforce_settings KV table, no migration).
  // =========================================================================
  const v7RtError = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'v7/error';
    return c.json({ error: error?.message ?? 'v7 routing/team error', code }, v7RoutingTeamErrorStatus(error));
  };
  const v7RtGet = (c, fn) => {
    try { return c.json(fn()); } catch (error) { return v7RtError(c, error); }
  };
  const v7RtPost = async (c, fn) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(fn(parsed.body)); } catch (error) { return v7RtError(c, error); }
  };

  // ---- B2: provider inventory / runtime observations / policy -------------
  app.get('/api/v1/v7/routing/status', (c) => v7RtGet(c, () => v7RoutingTeam.routingStatus()));
  app.get('/api/v1/v7/routing/state', (c) => v7RtGet(c, () => ({
    ...v7RoutingTeam.routingStatus(),
    inventory: v7RoutingTeam.getRoutingInventory().inventory,
  })));
  app.get('/api/v1/v7/routing/inventory', (c) => v7RtGet(c, () => v7RoutingTeam.getRoutingInventory()));
  app.post('/api/v1/v7/routing/inventory', (c) => v7RtPost(c, (body) => v7RoutingTeam.replaceRoutingInventory(body)));
  app.get('/api/v1/v7/routing/inventory/:id', (c) => v7RtGet(c, () => v7RoutingTeam.getRoutingEntry(c.req.param('id'))));
  app.put('/api/v1/v7/routing/inventory/:id', (c) => v7RtPost(c, (body) => v7RoutingTeam.putRoutingEntry(c.req.param('id'), body)));
  app.post('/api/v1/v7/routing/inventory/:id/state', (c) => v7RtPost(c, (body) => v7RoutingTeam.patchRoutingEntryState(c.req.param('id'), body)));
  app.get('/api/v1/v7/routing/runtime', (c) => v7RtGet(c, () => v7RoutingTeam.getRoutingRuntime()));
  app.put('/api/v1/v7/routing/runtime', (c) => v7RtPost(c, (body) => v7RoutingTeam.putRoutingRuntime(body)));
  app.post('/api/v1/v7/routing/outcomes', (c) => v7RtPost(c, (body) => v7RoutingTeam.recordRoutingOutcome(body)));
  app.get('/api/v1/v7/routing/policy', (c) => v7RtGet(c, () => v7RoutingTeam.getRoutingPolicy()));
  app.put('/api/v1/v7/routing/policy', (c) => v7RtPost(c, (body) => v7RoutingTeam.putRoutingPolicy(body)));
  app.post('/api/v1/v7/routing/decide', (c) => v7RtPost(c, (body) => v7RoutingTeam.decideRoute(body)));
  app.post('/api/v1/v7/routing/checkpoints/validate', (c) => v7RtPost(c, (body) => v7RoutingTeam.validateCheckpoint(body)));
  app.post('/api/v1/v7/routing/handoff/plan', (c) => v7RtPost(c, (body) => v7RoutingTeam.planProviderHandoff(body)));

  // ---- B3: Auto Team workspace templates / planning agents ---------------
  app.get('/api/v1/v7/team/status', (c) => v7RtGet(c, () => v7RoutingTeam.teamStatus()));
  app.get('/api/v1/v7/team/workspaces', (c) => v7RtGet(c, () => v7RoutingTeam.listWorkspaces()));
  app.post('/api/v1/v7/team/workspaces', (c) => v7RtPost(c, (body) => v7RoutingTeam.createWorkspaceConfig(body)));
  app.get('/api/v1/v7/team/workspaces/:workspaceId', (c) => v7RtGet(c, () => v7RoutingTeam.getWorkspaceConfig(c.req.param('workspaceId'))));
  app.patch('/api/v1/v7/team/workspaces/:workspaceId', (c) => v7RtPost(c, (body) => v7RoutingTeam.updateWorkspaceConfig(c.req.param('workspaceId'), body)));
  app.delete('/api/v1/v7/team/workspaces/:workspaceId', (c) => v7RtPost(c, (body) => v7RoutingTeam.deleteWorkspaceConfig(c.req.param('workspaceId'), body)));
  app.post('/api/v1/v7/team/workspaces/:workspaceId/delete', (c) => v7RtPost(c, (body) => v7RoutingTeam.deleteWorkspaceConfig(c.req.param('workspaceId'), body)));
  app.get('/api/v1/v7/team/agents', (c) => v7RtGet(c, () => v7RoutingTeam.listAgents()));
  app.put('/api/v1/v7/team/agents', (c) => v7RtPost(c, (body) => v7RoutingTeam.putAgents(body)));

  // ---- B3: team plans (create/edit/assign/activate/schedule/validate) -----
  app.get('/api/v1/v7/team/plans', (c) => v7RtGet(c, () => v7RoutingTeam.listPlans({ workspaceId: c.req.query('workspaceId') })));
  app.post('/api/v1/v7/team/plans', (c) => v7RtPost(c, (body) => v7RoutingTeam.createPlan(body)));
  app.get('/api/v1/v7/team/plans/:planId', (c) => v7RtGet(c, () => v7RoutingTeam.getPlan(c.req.param('planId'), { workspaceId: c.req.query('workspaceId') })));
  app.patch('/api/v1/v7/team/plans/:planId', (c) => v7RtPost(c, (body) => v7RoutingTeam.editPlan(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/edit', (c) => v7RtPost(c, (body) => v7RoutingTeam.editPlan(c.req.param('planId'), body)));
  app.patch('/api/v1/v7/team/plans/:planId/tasks/:taskId', (c) => v7RtPost(c, (body) => v7RoutingTeam.updatePlanTask(c.req.param('planId'), c.req.param('taskId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/assign', (c) => v7RtPost(c, (body) => v7RoutingTeam.assignPlan(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/activate', (c) => v7RtPost(c, (body) => v7RoutingTeam.activatePlan(c.req.param('planId'), body)));
  app.get('/api/v1/v7/team/plans/:planId/schedule', (c) => v7RtGet(c, () => v7RoutingTeam.schedulePlan(c.req.param('planId'), {})));
  app.post('/api/v1/v7/team/plans/:planId/schedule', (c) => v7RtPost(c, (body) => v7RoutingTeam.schedulePlan(c.req.param('planId'), body)));
  app.get('/api/v1/v7/team/plans/:planId/validate', (c) => v7RtGet(c, () => v7RoutingTeam.validatePlan(c.req.param('planId'), { requireOwners: c.req.query('requireOwners') === '1' })));
  app.post('/api/v1/v7/team/plans/:planId/validate', (c) => v7RtPost(c, (body) => v7RoutingTeam.validatePlan(c.req.param('planId'), body)));

  // ---- B3: ownership / handoff (planning records only) --------------------
  app.get('/api/v1/v7/team/plans/:planId/ownership', (c) => v7RtGet(c, () => v7RoutingTeam.getOwnership(c.req.param('planId'))));
  app.post('/api/v1/v7/team/plans/:planId/ownership/grant', (c) => v7RtPost(c, (body) => v7RoutingTeam.grantOwnership(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/ownership/transfer', (c) => v7RtPost(c, (body) => v7RoutingTeam.transferOwnership(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/ownership/revoke', (c) => v7RtPost(c, (body) => v7RoutingTeam.revokeOwnership(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/ownership/check', (c) => v7RtPost(c, (body) => v7RoutingTeam.checkWriteAuthority(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/handoffs', (c) => v7RtPost(c, (body) => v7RoutingTeam.issueHandoff(c.req.param('planId'), body)));
  app.get('/api/v1/v7/team/plans/:planId/handoffs', (c) => v7RtGet(c, () => v7RoutingTeam.listHandoffs(c.req.param('planId'))));
  app.post('/api/v1/v7/team/handoffs/:handoffId/validate', (c) => v7RtGet(c, () => v7RoutingTeam.validateHandoffRecord(c.req.param('handoffId'))));
  app.get('/api/v1/v7/team/handoffs/:handoffId/validate', (c) => v7RtGet(c, () => v7RoutingTeam.validateHandoffRecord(c.req.param('handoffId'))));

  // ---- B3: independent review (findings / resubmission / bounded repair) --
  app.get('/api/v1/v7/team/reviews', (c) => v7RtGet(c, () => v7RoutingTeam.listReviews({ planId: c.req.query('planId') })));
  app.get('/api/v1/v7/team/reviews/:reviewId', (c) => v7RtGet(c, () => v7RoutingTeam.getReview(c.req.param('reviewId'))));
  app.post('/api/v1/v7/team/plans/:planId/reviews', (c) => v7RtPost(c, (body) => v7RoutingTeam.openReview(c.req.param('planId'), body)));
  app.get('/api/v1/v7/team/plans/:planId/reviews', (c) => v7RtGet(c, () => v7RoutingTeam.listReviews({ planId: c.req.param('planId') })));
  app.post('/api/v1/v7/team/reviews/:reviewId/findings', (c) => v7RtPost(c, (body) => v7RoutingTeam.addReviewFinding(c.req.param('reviewId'), body)));
  app.post('/api/v1/v7/team/reviews/:reviewId/findings/:findingId/resolve', (c) => v7RtPost(c, (body) => v7RoutingTeam.resolveReviewFinding(c.req.param('reviewId'), c.req.param('findingId'), body)));
  app.post('/api/v1/v7/team/reviews/:reviewId/resubmit', (c) => v7RtPost(c, (body) => v7RoutingTeam.resubmitReview(c.req.param('reviewId'), body)));
  app.post('/api/v1/v7/team/reviews/:reviewId/decision', (c) => v7RtPost(c, (body) => v7RoutingTeam.decideReview(c.req.param('reviewId'), body)));

  // =========================================================================
  // V7.1 P0-01 — lifecycle coordinator owner HTTP surface.
  // Owner-only through the existing central auth gate (signed-out 401; a
  // signed-in non-owner stays 403 authz/route-not-wired). Planning calls are
  // side-effect free. Only the explicit owner Run (confirm:true) / advance
  // dispatch real prompt_runs rows via the existing owner prompt route and
  // DurablePromptScheduler — there is no second scheduler or queue.
  // =========================================================================
  const v7LcActor = (c) => {
    const authContext = c.get('authContext') ?? null;
    if (authContext && !authIsInstanceOwner(authContext)) return null;
    return { userId: authContext?.principal?.userId ?? bootstrap.owner.id, accountId: authContext?.principal?.accountId ?? null };
  };
  const v7LcError = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'lifecycle/error';
    if (error instanceof V7LifecycleError) {
      return c.json({ error: error.message, code, ...(error.details && Object.keys(error.details).length ? { details: error.details } : {}) }, v7LifecycleErrorStatus(error));
    }
    return c.json({ error: error?.message ?? 'lifecycle error', code }, 500);
  };
  const v7LcBody = async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return { error: v7BadBody(c) };
    return { body: parsed.body };
  };
  // In-process call to the SAME owner POST /api/v1/prompts route (same
  // validation, atomic transaction, conversation/context, commandId idempotency
  // and scheduler.kick). The caller's first-party credentials are forwarded;
  // no self-asserted identity header is created.
  const v7LcDispatchPrompt = (c) => async (payload) => {
    const headers = { 'content-type': 'application/json' };
    for (const name of ['cookie', 'authorization', 'x-shall-token']) {
      const value = c.req.header(name);
      if (value) headers[name] = value;
    }
    const res = await app.request('http://localhost/api/v1/prompts', {
      method: 'POST', headers, body: JSON.stringify(payload),
    });
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON failure body */ }
    return { status: res.status, body: data };
  };
  const v7LcCancelPrompt = (promptId, reason) => scheduler.cancel(promptId, reason);

  app.get('/api/v1/v7/lifecycle/status', (c) => {
    try { return c.json(v7Lifecycle.lifecycleStatus()); } catch (error) { return v7LcError(c, error); }
  });
  app.get('/api/v1/v7/lifecycle/runs', (c) => {
    try { return c.json(v7Lifecycle.listRuns()); } catch (error) { return v7LcError(c, error); }
  });
  app.post('/api/v1/v7/lifecycle/runs', async (c) => {
    const actor = v7LcActor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    const parsed = await v7LcBody(c);
    if (parsed.error) return parsed.error;
    try { return c.json(v7Lifecycle.createRun(parsed.body, { actor }), 201); } catch (error) { return v7LcError(c, error); }
  });
  app.get('/api/v1/v7/lifecycle/runs/:runId', (c) => {
    try { return c.json(v7Lifecycle.getRun(c.req.param('runId'))); } catch (error) { return v7LcError(c, error); }
  });
  const v7LcEditPlan = async (c) => {
    const actor = v7LcActor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    const parsed = await v7LcBody(c);
    if (parsed.error) return parsed.error;
    try { return c.json(v7Lifecycle.editPlan(c.req.param('runId'), parsed.body, { actor })); } catch (error) { return v7LcError(c, error); }
  };
  app.post('/api/v1/v7/lifecycle/runs/:runId/plan', v7LcEditPlan);
  app.patch('/api/v1/v7/lifecycle/runs/:runId/plan', v7LcEditPlan);
  const v7LcRun = async (c) => {
    const actor = v7LcActor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    const parsed = await v7LcBody(c);
    if (parsed.error) return parsed.error;
    try {
      return c.json(await v7Lifecycle.authorizeRun(c.req.param('runId'), parsed.body, { actor, dispatchPrompt: v7LcDispatchPrompt(c) }));
    } catch (error) { return v7LcError(c, error); }
  };
  app.post('/api/v1/v7/lifecycle/runs/:runId/run', v7LcRun);
  app.post('/api/v1/v7/lifecycle/runs/:runId/authorize', v7LcRun);
  app.post('/api/v1/v7/lifecycle/runs/:runId/advance', async (c) => {
    const actor = v7LcActor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    const parsed = await v7LcBody(c);
    if (parsed.error) return parsed.error;
    try {
      return c.json(await v7Lifecycle.advance(c.req.param('runId'), parsed.body, { actor, dispatchPrompt: v7LcDispatchPrompt(c) }));
    } catch (error) { return v7LcError(c, error); }
  });
  app.post('/api/v1/v7/lifecycle/runs/:runId/stop', async (c) => {
    const actor = v7LcActor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    const parsed = await v7LcBody(c);
    if (parsed.error) return parsed.error;
    try { return c.json(v7Lifecycle.stop(c.req.param('runId'), parsed.body, { actor, cancelPrompt: v7LcCancelPrompt })); } catch (error) { return v7LcError(c, error); }
  });
  const v7LcRevoke = async (c) => {
    const actor = v7LcActor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    const parsed = await v7LcBody(c);
    if (parsed.error) return parsed.error;
    try { return c.json(v7Lifecycle.revoke(c.req.param('runId'), parsed.body, { actor, cancelPrompt: v7LcCancelPrompt })); } catch (error) { return v7LcError(c, error); }
  };
  app.post('/api/v1/v7/lifecycle/runs/:runId/revoke', v7LcRevoke);
  app.post('/api/v1/v7/lifecycle/runs/:runId/authorization/revoke', v7LcRevoke);
  app.post('/api/v1/v7/lifecycle/runs/:runId/resume', async (c) => {
    const actor = v7LcActor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    const parsed = await v7LcBody(c);
    if (parsed.error) return parsed.error;
    try { return c.json(v7Lifecycle.resume(c.req.param('runId'), parsed.body, { actor })); } catch (error) { return v7LcError(c, error); }
  });

  // Live, project-relative queue ranks in the scheduler's within-project claim
  // order: priority band, then created_at, then rowid. Cross-project fairness,
  // dependencies, scheduled_for and per-project concurrency can still change
  // when a queued run actually starts, so this is a transparent queue ordinal,
  // not a start-time promise. `position` stays the durable insertion ordinal.
  const promptQueuePositions = (projectId) => new Map(
    db.prepare(`SELECT id FROM prompt_runs
      WHERE project_id = ? AND status = 'queued' AND cancel_requested = 0
      ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
        created_at ASC, rowid ASC`).all(projectId).map((r, index) => [r.id, index + 1]),
  );

  app.post('/api/v1/prompts', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    // V6.4 A09: attribute the prompt context and all child records to the
    // verified session principal (legacy unconfigured mode keeps the owner).
    const authContext = c.get('authContext') ?? null;
    const actorUserId = authContext?.principal?.userId ?? bootstrap.owner.id;
    if (!body.promptText?.trim()) return c.json({ error: 'a prompt is required' }, 400);
    if (!body.projectId) return c.json({ error: 'projectId is required; the UI active project is not an execution target' }, 400);
    // V6.5 local tools: optional per-prompt tool selection. Absent = legacy
    // (no restriction recorded). Canonical body is `toolSelection:
    // {allowedTools:[...], restrictions?:{workspace,project,agent}}`; the flat
    // `allowedTools` + `toolRestrictions` form is accepted as a convenience.
    // The shape is parsed here and validated against the enabled plugin tool
    // registry + the prompt's own scope BEFORE anything is inserted.
    let toolSelection = null;
    const hasNestedToolSelection = body.toolSelection !== undefined && body.toolSelection !== null;
    const hasFlatToolSelection = (body.allowedTools !== undefined && body.allowedTools !== null)
      || (body.toolRestrictions !== undefined && body.toolRestrictions !== null);
    if (hasNestedToolSelection || hasFlatToolSelection) {
      const rawSelection = hasNestedToolSelection
        ? body.toolSelection
        : { allowedTools: body.allowedTools, restrictions: body.toolRestrictions ?? {} };
      const parsedToolSelection = parseToolSelectionInput(rawSelection);
      if (!parsedToolSelection.ok) return c.json({ error: parsedToolSelection.error, code: parsedToolSelection.code }, 400);
      toolSelection = parsedToolSelection.selection;
    }
    const commandId = body.commandId ?? c.req.header('idempotency-key') ?? null;
    if (commandId != null && (typeof commandId !== 'string' || !commandId.trim() || commandId.length > 160)) {
      return c.json({ error: 'commandId/Idempotency-Key must be a non-empty string of at most 160 characters' }, 400);
    }
    if (commandId) {
      const existing = db.prepare("SELECT * FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.commandId') = ?").get(body.projectId, commandId);
      if (existing) {
        if (existing.prompt_text !== body.promptText) {
          return c.json({
            error: 'idempotency key was already used with a different prompt',
            code: 'queue/command-conflict',
          }, 409);
        }
        const existingTools = readToolSelection(promptMeta(existing));
        const existingSelection = existingTools.present ? existingTools.selection : null;
        if ((existingTools.present && !existingTools.selection) || !toolSelectionsEqual(existingSelection, toolSelection)) {
          return c.json({ error: 'idempotency key was already used with a different tool selection', code: 'tools/idempotency-conflict' }, 409);
        }
        return c.json({
          id: existing.id, position: existing.position, projectId: existing.project_id, conversationId: existing.conversation_id,
          backlogId: existing.backlog_id, mode: existing.mode, idempotent: true,
          queuePosition: promptQueuePositions(existing.project_id).get(existing.id) ?? null,
          toolSelection: existingSelection,
          ...promptGoalFields(existing),
        }, 200);
      }
    }
    // V6.5: an optional goalId attaches the new prompt to an existing Goal in
    // the same workspace. The Goal is read with the server-bound owner and the
    // workspace comes from the validated project row (never from the body).
    let requestedGoal = null;
    if (body.goalId != null) {
      if (typeof body.goalId !== 'string' || !body.goalId.trim()) return c.json({ error: 'goalId must be a non-empty string', code: 'goals/invalid-input' }, 400);
      try { requestedGoal = goals.get({ goalId: body.goalId.trim(), actorId: actorUserId }); }
      catch (error) { return queueErrorResponse(c, error); }
      const projectRow = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(body.projectId);
      if (!projectRow) return c.json({ error: 'project not found' }, 404);
      if (requestedGoal.workspaceId !== projectRow.workspace_id) return c.json({ error: 'goal and prompt project must be in the same workspace', code: 'goals/workspace-mismatch' }, 409);
    }
    const title = body.title == null ? null : String(body.title).trim().slice(0, 240) || null;
    // V7 E3 fix (disk-full): resolve the intended conversation with READS only
    // here. Creating/updating the conversation row now happens inside the
    // same atomic write transaction as the prompt_runs insert below, so a
    // failed prompt never leaves an orphan conversation row behind.
    const conversationTitle = title ?? (body.promptText.trim().split('\n')[0].slice(0, 80) || 'New chat');
    let conversationId;
    try {
      if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(body.projectId)) throw new Error('project not found');
      if (body.conversationId != null && typeof body.conversationId !== 'string') throw new Error('conversationId must be text');
      const requestedConversationId = typeof body.conversationId === 'string' && body.conversationId ? body.conversationId : null;
      if (requestedConversationId) {
        const existingConversation = db.prepare('SELECT id, project_id FROM conversations WHERE id = ?').get(requestedConversationId);
        if (existingConversation && existingConversation.project_id !== body.projectId) throw new Error('conversation belongs to another project');
        conversationId = requestedConversationId;
      } else {
        // Same format as ConversationService.create()'s newId('conv').
        conversationId = `conv_${randomUUID().slice(0, 12)}`;
      }
    } catch (error) { return c.json({ error: error.message }, 400); }
    const backlogId = body.backlogId ?? 'bl_general';
    const backlogRow = db.prepare('SELECT id, archived_at FROM backlogs WHERE id = ?').get(backlogId);
    if (!backlogRow) return c.json({ error: 'backlog not found' }, 400);
    if (backlogRow.archived_at) return c.json({ error: 'cannot submit into an archived backlog' }, 400);
    let scheduledFor = null;
    if (body.scheduledFor != null && body.scheduledFor !== '') {
      const when = new Date(body.scheduledFor);
      if (Number.isNaN(when.getTime())) return c.json({ error: 'scheduledFor must be an ISO date/time' }, 400);
      scheduledFor = when.toISOString();
    }
    let dependencies = [];
    if (body.dependencies !== undefined) {
      if (!Array.isArray(body.dependencies)) return c.json({ error: 'dependencies must be an array of prompt ids' }, 400);
      dependencies = [...new Set(body.dependencies.filter((v) => typeof v === 'string' && v.trim()))];
      if (dependencies.length > 50) return c.json({ error: 'at most 50 dependencies are allowed' }, 400);
    }
    const permissionMode = body.permissionMode ?? 'auto';
    let promptPermission;
    try { promptPermission = permissions.resolvePromptPermission({ projectId: body.projectId, userId: actorUserId, permissionMode, permissionGrantId: body.permissionGrantId ?? null }); }
    catch (error) { return c.json({ error: error.message, code: error.code ?? 'permission/invalid' }, 400); }
    const requestedMode = body.mode ?? 'ask';
    // A shared principal may create an execute/autonomous prompt only when the
    // explicit execute action still covers the project's workspace + project.
    // A write-only share can still create conversational prompts (w98) but can
    // never schedule engineering execution by escalating mode through the body.
    if (authContext && ['execute', 'autonomous'].includes(requestedMode)) {
      const projectRow = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(body.projectId);
      if (!projectRow) return c.json({ error: 'project not found' }, 404);
      try {
        principalAuthz.assertExecutionTarget(authContext, {
          workspaceId: projectRow.workspace_id, projectId: projectRow.id, action: 'execute',
        });
      } catch (error) { return authzErrorResponse(c, error); }
    }
    // A non-owner authenticated principal cannot request owner-only policy
    // escalation through the prompt body either (same clamp as execute route).
    if (authContext && !authIsInstanceOwner(authContext)) {
      if (body.permissionProfile === 'owner-authorized') {
        return c.json({
          error: 'the owner-authorized permission profile is reserved to the instance owner',
          code: 'execution/permission-escalation',
        }, 403);
      }
      const requestedPolicy = body.executionPolicy && typeof body.executionPolicy === 'object' && !Array.isArray(body.executionPolicy)
        ? body.executionPolicy : {};
      if (requestedPolicy.network === 'allow-explicit' || requestedPolicy.selfModification === true || requestedPolicy.allowFallback === true) {
        return c.json({
          error: 'network, self-modification and fallback execution policy escalation cannot be requested by a non-owner principal',
          code: 'execution/policy-escalation',
        }, 403);
      }
    }
    const manualApprovalRequired = permissionMode === 'manual' && ['execute','autonomous'].includes(requestedMode);
    const effectivePermissionProfile = permissionMode === 'full_admin' ? (['execute','autonomous'].includes(requestedMode) ? 'owner-authorized' : undefined) : permissionMode === 'manual' ? (manualApprovalRequired ? 'workspace-write' : 'read-only') : (['ask-only','read-only','project-default'].includes(body.permissionProfile) ? body.permissionProfile : undefined);
    const requestedModelId = body.modelId == null || body.modelId === '' || body.modelId === 'auto' ? null : String(body.modelId);
    let selectedModel = null;
    if (requestedModelId) {
      selectedModel = db.prepare('SELECT id, source, identifier, lifecycle FROM models WHERE id = ?').get(requestedModelId) ?? null;
      if (!selectedModel) return c.json({ error: 'The selected model is no longer available. Choose AUTO or refresh the model catalog.', code: 'model/not-found' }, 400);
      if (selectedModel.source !== 'ollama' || !['qualified','active'].includes(selectedModel.lifecycle)) return c.json({ error: 'The selected model cannot be invoked by this runtime yet (only installed local Ollama models with active or qualified lifecycle are supported). Choose AUTO or a local model; no automatic substitution was made.', code: 'model/unsupported' }, 400);
    }
    let ctx;
    try {
      ctx = createExecutionContext(db, {
        projectId: body.projectId,
        repositoryId: body.repositoryId,
        worktreeId: body.worktreeId,
        branch: body.branch,
        agentId: body.agentId,
        sessionId: body.sessionId,
        conversationId,
        permissionProfile: effectivePermissionProfile,
        environment: body.environment,
        executionPolicy: body.executionPolicy,
        mode: requestedMode,
      }, {
        ownerId: actorUserId,
        initiatorAuthorizer: authContext
          ? () => principalAuthz.check(authContext, {
            type: 'project', id: body.projectId,
            action: ['execute', 'autonomous'].includes(requestedMode) ? 'execute' : 'write',
          }).allowed === true
          : undefined,
      });
    } catch (error) {
      return c.json({ error: error.message, code: error.code ?? 'context/invalid' }, 400);
    }
    for (const dependencyId of dependencies) {
      const dep = db.prepare('SELECT id, project_id FROM prompt_runs WHERE id = ?').get(dependencyId);
      if (!dep || dep.project_id !== ctx.projectId) return c.json({ error: `dependency '${dependencyId}' not found in the explicit project` }, 400);
    }
    const requestedRole = body.role ?? body.requestedRole ?? null;
    if (requestedRole != null && (typeof requestedRole !== 'string' || !/^[a-z0-9-]{1,80}$/.test(requestedRole))) {
      return c.json({ error: 'role must be a valid workforce role slug' }, 400);
    }
    const attachmentIds = Array.isArray(body.attachmentIds) ? body.attachmentIds.filter((x) => typeof x === 'string') : [];
    for (const attachmentId of attachmentIds) {
      const attachment = db.prepare('SELECT id, project_id FROM attachments WHERE id = ?').get(attachmentId);
      if (!attachment || attachment.project_id !== ctx.projectId) {
        return c.json({ error: `attachment '${attachmentId}' does not belong to the explicitly selected project` }, 400);
      }
    }
    // V6.5 local tools — validate the explicit tool selection against the
    // CURRENT enabled plugin tool registry and the prompt's own scope. A
    // disabled plugin, an arbitrary command name (shell or otherwise), or a
    // selection restricted to another workspace/project/agent is refused
    // before any prompt row is written.
    if (toolSelection) {
      const toolVerdict = validateToolSelection(toolSelection, {
        enabledTools: enabledPluginTools(),
        workspaceId: ctx.workspaceId ?? null,
        projectId: ctx.projectId,
        agentId: requestedRole ?? null,
      });
      if (!toolVerdict.ok) {
        return c.json({
          error: toolVerdict.error,
          code: toolVerdict.code,
          ...(toolVerdict.field ? { field: toolVerdict.field } : {}),
          ...(toolVerdict.tools ? { tools: toolVerdict.tools } : {}),
        }, 403);
      }
    }
    const id = `pr_${randomUUID().slice(0, 8)}`;
    const priority = ['low', 'medium', 'high', 'critical'].includes(body.priority) ? body.priority : 'medium';
    // `position` is a durable per-project insertion ordinal (also used by the
    // backlog list ordering). Counting only currently queued rows restarts at 1
    // after the queue drains and collides with historical positions; every
    // other prompt-creation path already uses MAX(position) + 1.
    const position = (db.prepare('SELECT COALESCE(MAX(position), 0) p FROM prompt_runs WHERE project_id = ?').get(ctx.projectId).p ?? 0) + 1;
    let initialStatus = (body.queueOnly === true || manualApprovalRequired) ? 'waiting' : 'queued';
    // Conversational modes bind a local model at enqueue; if none exists they
    // honestly wait instead of creating a work item or calling a paid API.
    const capacity = (ctx.mode === 'execute' || ctx.mode === 'autonomous') ? null : (() => {
      const m = selectedModel ?? pickConversationModel();
      return m ? { type: 'local_model', identifier: m.identifier, modelId: m.id, modelIdentifier: m.identifier, ...(selectedModel ? { explicit: true } : {}) } : null;
    })();
    const parentPromptId = body.parentPromptId ?? null;
    if (parentPromptId) {
      const parent = db.prepare('SELECT id, project_id FROM prompt_runs WHERE id = ?').get(parentPromptId);
      if (!parent || parent.project_id !== ctx.projectId) return c.json({ error: 'parent prompt not found in the explicit project' }, 400);
    }
    // V6.5 local tools — persist the validated selection in metadata_json
    // (no schema migration needed). Keep the legacy commandId/metadata
    // behaviour; an unvalidated body.metadata.toolSelection is never written.
    // V7.1 P0-01: keep caller metadata (e.g. the lifecycle link) alongside the
    // commandId idempotency marker. contextInjection is still stripped below.
    const suppliedPromptMetadata = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata) ? body.metadata : null;
    const storedPromptMetadata = commandId
      ? { ...(suppliedPromptMetadata ?? {}), commandId }
      : (suppliedPromptMetadata ? { ...suppliedPromptMetadata } : {});
    // V7 C3: only the prompt worker may record a Context Manager injection.
    // A caller-supplied value is never trusted as injection provenance.
    delete storedPromptMetadata.contextInjection;
    if (toolSelection) storedPromptMetadata.toolSelection = toolSelection;
    else delete storedPromptMetadata.toolSelection;
    // V7 E3 fix (disk-full): the conversation row, prompt_runs row, execution
    // context, goal attachment, approval proposal, attachment links, message
    // marker, requirements and initial steps are now written in ONE atomic
    // transaction. SQLite writes before this block are reads only. Product
    // services that start their own BEGIN participate via the db.isTransaction
    // guard they already check, so goals.attach joins instead of nesting.
    const isStorageFull = (error) => error?.errcode === 13
      || /SQLITE_FULL|database or disk is full/i.test(String(error?.message ?? error));
    const promptCreateTransaction = (work) => {
      if (db.isTransaction === true) return work();
      db.exec('BEGIN IMMEDIATE');
      try { const out = work(); db.exec('COMMIT'); return out; }
      catch (error) { try { db.exec('ROLLBACK'); } catch { /* no transaction active */ } throw error; }
    };
    let proposal = null;
    let created;
    try {
      created = promptCreateTransaction(() => {
        conversations.ensure({ id: conversationId, projectId: body.projectId, title: conversationTitle });
        db.prepare(`INSERT INTO prompt_runs
            (id, project_id, prompt_text, title, priority, position, mode, requested_role, context_json, capacity_json,
             conversation_id, backlog_id, parent_prompt_id, scheduled_for, dependencies_json, updated_at, status, metadata_json,
             permission_mode, permission_grant_id, requested_model_id, manual_proposal_id)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          id, ctx.projectId, body.promptText, title, priority, position, ctx.mode, requestedRole, JSON.stringify(ctx), capacity ? JSON.stringify(capacity) : null,
          conversationId, backlogId, parentPromptId, scheduledFor, JSON.stringify(dependencies), new Date().toISOString(),
          initialStatus, promptMetaJson(storedPromptMetadata),
          permissionMode, promptPermission.grant?.id ?? null, requestedModelId, null,
        );
        persistExecutionContext(db, ctx, { promptRunId: id });
        if (requestedGoal) {
          goals.attach({ goalId: requestedGoal.id, actorId: actorUserId, promptRunId: id });
          const inserted = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
          const goalBlockers = promptHoldBlockers(inserted);
          if (goalBlockers.length) {
            if (initialStatus === 'queued') {
              if (holdQueuedPromptForBlockers(inserted, goalBlockers)) initialStatus = 'waiting';
            } else {
              holdMetadataForBlockers(inserted, goalBlockers);
            }
          }
        }
        if (manualApprovalRequired) {
          proposal = permissions.createProposal({ userId: actorUserId, projectId: ctx.projectId, promptId: id, requestedMode, payload: { promptText: body.promptText, title, requestedMode, requestedRole, conversationId, backlogId, attachmentIds }, ttlSeconds: 3600 });
          db.prepare('UPDATE prompt_runs SET manual_proposal_id = ?, updated_at = ? WHERE id = ?').run(proposal.id, new Date().toISOString(), id);
          pushStep(id, 'Manual approval required', `proposal ${proposal.id} · scope project ${ctx.projectId} · expires ${proposal.expiresAt}`);
        }
        const linkAttachment = db.prepare('UPDATE attachments SET prompt_run_id = ? WHERE id = ? AND project_id = ?');
        for (const attachmentId of attachmentIds) linkAttachment.run(id, attachmentId, ctx.projectId);
        conversations.markMessage(conversationId, ctx.projectId, { titleHint: title });
        if (body.requirements !== undefined) {
          try { traceability.addRequirements(id, { projectId: ctx.projectId, requirements: body.requirements }); }
          catch (error) { pushStep(id, 'Requirements', `traceability link failed: ${error.message}`); }
        }
        pushStep(id, initialStatus === 'waiting' ? 'Saved to backlog' : 'Queued', `explicit project ${ctx.projectId} · mode ${ctx.mode} · permission ${permissionMode} · model ${requestedModelId ? 'explicit' : 'AUTO'} · priority ${priority}`);
        return {
          queuePosition: initialStatus === 'queued' ? (promptQueuePositions(ctx.projectId).get(id) ?? null) : null,
          createdRow: db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id),
        };
      });
    } catch (error) {
      if (isStorageFull(error)) {
        return c.json({
          error: 'the local database is full; free disk space and retry this prompt',
          code: 'storage/full',
        }, 507);
      }
      // A concurrent commandId winner is detected by the UNIQUE index; the
      // transaction rollout above already discarded this request's rows.
      if (commandId && /UNIQUE constraint failed/i.test(String(error.message))) {
        const existing = db.prepare("SELECT * FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.commandId') = ?").get(body.projectId, commandId);
        if (existing && existing.prompt_text !== body.promptText) {
          return c.json({
            error: 'idempotency key was already used with a different prompt',
            code: 'queue/command-conflict',
          }, 409);
        }
        if (existing && existing.prompt_text === body.promptText) {
          const existingTools = readToolSelection(promptMeta(existing));
          const existingSelection = existingTools.present ? existingTools.selection : null;
          if ((existingTools.present && !existingTools.selection) || !toolSelectionsEqual(existingSelection, toolSelection)) {
            return c.json({ error: 'idempotency key was already used with a different tool selection', code: 'tools/idempotency-conflict' }, 409);
          }
          return c.json({ id: existing.id, position: existing.position, projectId: existing.project_id, conversationId: existing.conversation_id, backlogId: existing.backlog_id, mode: existing.mode, idempotent: true, queuePosition: promptQueuePositions(existing.project_id).get(existing.id) ?? null, toolSelection: existingSelection, ...promptGoalFields(existing) }, 200);
        }
      }
      if (error instanceof QueueError || error instanceof GoalError || error?.name === 'GoalError') return queueErrorResponse(c, error);
      throw error;
    }
    scheduler.kick();
    return c.json({ id, position, queuePosition: created.queuePosition, status: created.createdRow?.status ?? initialStatus, projectId: ctx.projectId, conversationId, backlogId, executionId: ctx.executionId, contextHash: ctx.contextHash, mode: ctx.mode, permissionMode, requestedModelId, approvalRequired: Boolean(manualApprovalRequired), proposalId: proposal?.id ?? null, toolSelection: toolSelection ?? null, ...promptGoalFields(created.createdRow) }, 201);
  });

  app.get('/api/v1/prompts', (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'projectId query parameter is required' }, 400);
    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
    if (!project) return c.json({ error: 'project not found' }, 404);
    // Pages are always anchored at the newest runs (`created_at DESC, rowid
    // DESC`) so a long history can never push recent or active work out of the
    // fixed window. Ascending order (the legacy shell reverses the array to
    // render newest-first) remains the default presentation order within a
    // page; `order=desc` is available for consumers that want newest-first.
    const rawLimit = c.req.query('limit');
    const rawOffset = c.req.query('offset');
    const rawOrder = c.req.query('order');
    const limit = rawLimit === undefined || rawLimit === '' ? 200 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return c.json({ error: 'limit must be an integer between 1 and 500' }, 400);
    const offset = rawOffset === undefined || rawOffset === '' ? 0 : Number(rawOffset);
    if (!Number.isSafeInteger(offset) || offset < 0) return c.json({ error: 'offset must be a non-negative integer' }, 400);
    const order = rawOrder === undefined || rawOrder === '' ? 'asc' : String(rawOrder).toLowerCase();
    if (order !== 'asc' && order !== 'desc') return c.json({ error: 'order must be asc or desc' }, 400);
    // V6.5 inline queue delete tombstones a prompt (status cancelled + a
    // metadata tombstone) instead of removing its history. Tombstoned rows are
    // hidden by default; ?includeDeleted=1 exposes them for Undo / audit.
    const includeDeleted = ['1', 'true'].includes(String(c.req.query('includeDeleted') ?? '').toLowerCase());
    const visibility = includeDeleted ? '' : "AND json_extract(COALESCE(metadata_json,'{}'),'$.tombstone') IS NULL";
    // V6.4 §5: for a session principal, constrain the prompt collection by the
    // w58-accessible prompt ids inside SQL BEFORE COUNT / LIMIT / OFFSET.
    const authContext = c.get('authContext') ?? null;
    const promptAccess = authContext ? 'AND id IN (SELECT value FROM json_each(?))' : '';
    const promptAccessArgs = authContext
      ? [JSON.stringify(authzAccessibleIds(authContext, 'prompt', 'read'))]
      : [];
    const total = db.prepare(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? ${visibility} ${promptAccess}`).get(projectId, ...promptAccessArgs).c;
    const rows = db.prepare(`SELECT * FROM prompt_runs WHERE project_id = ? ${visibility} ${promptAccess}
      ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`).all(projectId, ...promptAccessArgs, limit, offset);
    if (order === 'asc') rows.reverse();
    const queued = db.prepare(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'queued' ${promptAccess}`).get(projectId, ...promptAccessArgs).c;
    const waiting = db.prepare(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'waiting' ${promptAccess}`).get(projectId, ...promptAccessArgs).c;
    const running = db.prepare(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'running' ${promptAccess}`).get(projectId, ...promptAccessArgs).c;
    const queuePositions = promptQueuePositions(projectId);
    const hasMore = offset + rows.length < total;
    const goalCache = new Map();
    const runs = rows.map((r) => {
      const meta = promptMeta(r);
      const waitingForDispatch = ['queued', 'waiting'].includes(r.status) && !meta.tombstone;
      return {
        ...r, steps: JSON.parse(r.steps_json || '[]'),
        output_html: r.output_text
          ? (() => { try { return renderMarkdownSafe(r.output_text); } catch { return null; } })()
          : null,
        attachments: db.prepare('SELECT id, filename, mime, size_bytes, sha256, initiative_id FROM attachments WHERE prompt_run_id = ? AND project_id = ? ORDER BY created_at').all(r.id, projectId),
        queuePosition: queuePositions.get(r.id) ?? null,
        ...promptGoalFields(r, goalCache),
        toolSelection: promptToolSelectionView(r),
        blockedReasons: waitingForDispatch ? promptDispatchBlockers(r) : [],
        tombstoned: Boolean(meta.tombstone),
        tombstone: meta.tombstone ?? null,
      };
    });
    return c.json({
      projectId, runs, queued, waiting, running,
      total, limit, offset, order, hasMore, nextOffset: hasMore ? offset + rows.length : null, includeDeleted,
    });
  });

  app.post('/api/v1/prompts/:id/cancel', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const run = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(c.req.param('id'));
    if (!run) return c.json({ error: 'not found' }, 404);
    if (body.projectId && run.project_id !== body.projectId) return c.json({ error: 'not found' }, 404);
    const result = scheduler.cancel(run.id, body.reason ?? 'cancelled by owner');
    if (!result.changed) return c.json({ error: `cannot cancel a run in status ${result.status}`, status: result.status }, 409);
    pushStep(run.id, 'Cancellation', result.cancelling ? 'cancellation requested; stopping in-flight work' : 'cancelled');
    if (result.cancelling) return c.json({ cancelling: run.id, status: 'cancelling' }, 202);
    if (run.work_item_id) moveWorkItem(run.id, run.work_item_id, 'cancelled', result.status === 'waiting' ? 'Cancelled while waiting' : 'Cancelled while queued');
    return c.json({ cancelled: run.id, status: 'cancelled' });
  });

  // --- Project deletion: unlink (records only) or delete (records + files).
  // Linked repos are read-only imports and are NEVER touched on disk. ---
  app.delete('/api/v1/projects/:id', (c) => {
    const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(c.req.param('id'));
    if (!p) return c.json({ error: 'not found' }, 404);
    const mode = c.req.query('mode') === 'files' ? 'files' : 'unlink';
    const itemIds = db.prepare('SELECT id FROM work_items WHERE project_id = ?').all(p.id).map((r) => r.id);
    let filesRemoved = 0;
    if (mode === 'files') {
      for (const a of db.prepare('SELECT path FROM attachments WHERE project_id = ?').all(p.id)) {
        const abs = join(effectiveDataDir, a.path);
        try { if (existsSync(abs)) { rmSync(abs); filesRemoved++; } } catch { /* count honestly */ }
      }
    }
    const del = (sql, ...args) => db.prepare(sql).run(...args);
    // FK-deferred cascade: this project's rows only, checks re-enabled after.
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      for (const id of itemIds) {
        del('DELETE FROM stage_transitions WHERE work_item_id = ?', id);
        del('DELETE FROM work_item_deps WHERE work_item_id = ? OR depends_on_id = ?', id, id);
        del('DELETE FROM checkpoints WHERE work_item_id = ?', id);
        del('DELETE FROM routing_decisions WHERE work_item_id = ?', id);
        del('DELETE FROM agent_events WHERE work_item_id = ?', id);
        del('DELETE FROM approvals WHERE scope_id = ?', id);
        del('DELETE FROM audit_events WHERE work_item_id = ?', id);
        del('DELETE FROM notifications WHERE ref_id = ?', id);
      }
      for (const repo of db.prepare('SELECT id FROM repositories WHERE project_id = ?').all(p.id)) {
        del('DELETE FROM execution_contexts WHERE repository_id = ?', repo.id);
        del('DELETE FROM worktrees WHERE repository_id = ?', repo.id);
      }
      del('DELETE FROM execution_contexts WHERE project_id = ?', p.id);
      del('DELETE FROM agent_handoffs WHERE project_id = ?', p.id);
      del('DELETE FROM project_agent_availability WHERE project_id = ?', p.id);
      del('DELETE FROM attachments WHERE project_id = ?', p.id);
      del('DELETE FROM prompt_runs WHERE project_id = ?', p.id);
      del('DELETE FROM work_items WHERE project_id = ?', p.id);
      del('DELETE FROM knowledge_records WHERE project_id = ?', p.id);
      del('DELETE FROM project_teams WHERE project_id = ?', p.id);
      del('DELETE FROM agent_events WHERE project_id = ?', p.id);
      del('DELETE FROM repositories WHERE project_id = ?', p.id);
      del('DELETE FROM projects WHERE id = ?', p.id);
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
    const active = workforce.getSetting('active_project');
    if (active?.id === p.id) workforce.setSetting('active_project', { id: null });
    return c.json({ deleted: p.id, mode, workItemsRemoved: itemIds.length, filesRemoved });
  });

  // --- AI Engineering Workforce (WORKFORCE_EXTENSION_SPEC): org structure,
  // role catalogue, routing matrix, workload targets, collaboration feed. ---
  app.get('/api/v1/workforce', (c) => {
    const providerRows = db.prepare('SELECT kind, auth_status, eligibility_json FROM providers').all();
    const providerStatus = {};
    for (const p of providerRows) providerStatus[p.kind] = p.auth_status === 'authenticated' ? 'connected' : 'not_authenticated';
    const allocation = workforce.actualAllocation();
    return c.json({
      stats: workforceSeed.departments ? workforce.stats() : workforce.stats(),
      org: workforce.orgChart(),
      targets: workforce.listTargets(),
      actual: allocation,
      providerStatus,
      settings: { concurrency: workforce.getSetting('concurrency'), automation: workforce.getSetting('automation') },
    });
  });

  app.get('/api/v1/workforce/roles', (c) => c.json({ roles: workforce.listRoles({ department: c.req.query('department'), includeArchived: c.req.query('archived') === '1' }) }));
  app.post('/api/v1/workforce/roles', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json(workforce.createRole(b), 201); } catch (e) { return c.json({ error: e.message }, 400); }
  });
  app.get('/api/v1/workforce/roles/:slug', (c) => {
    try {
      const role = workforce.getRole(c.req.param('slug'));
      return c.json({ role, versions: workforce.roleVersions(role.id), routingPref: workforce.getRoutingPref(role.id) });
    } catch (e) { return c.json({ error: e.message }, 404); }
  });
  app.patch('/api/v1/workforce/roles/:slug', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json(workforce.updateRole(c.req.param('slug'), b)); } catch (e) { return c.json({ error: e.message }, 400); }
  });
  app.post('/api/v1/workforce/roles/:slug/clone', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json(workforce.cloneRole(c.req.param('slug'), b), 201); } catch (e) { return c.json({ error: e.message }, 400); }
  });
  app.post('/api/v1/workforce/roles/:slug/archive', (c) => {
    try { return c.json(workforce.archiveRole(c.req.param('slug'))); } catch (e) { return c.json({ error: e.message }, 404); }
  });
  app.post('/api/v1/workforce/roles/:slug/restore/:version', (c) => {
    try { return c.json(workforce.restoreRoleVersion(c.req.param('slug'), Number(c.req.param('version')))); } catch (e) { return c.json({ error: e.message }, 400); }
  });

  app.get('/api/v1/workforce/matrix', (c) => {
    const providerRows = db.prepare('SELECT kind, auth_status FROM providers').all();
    const providerStatus = {};
    for (const p of providerRows) providerStatus[p.kind] = p.auth_status === 'authenticated' ? 'connected' : 'not_authenticated';
    return c.json({ matrix: workforce.assignmentMatrix(providerStatus) });
  });
  app.post('/api/v1/workforce/matrix/:slug', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json(workforce.setRoutingPref(c.req.param('slug'), b)); } catch (e) { return c.json({ error: e.message }, 400); }
  });
  app.post('/api/v1/workforce/matrix/restore-defaults', (c) => c.json(workforce.restoreRecommendedRouting()));

  app.get('/api/v1/workforce/targets', (c) => c.json({ targets: workforce.listTargets(), actual: workforce.actualAllocation() }));
  app.post('/api/v1/workforce/targets', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json({ targets: workforce.setTarget(b) }); } catch (e) { return c.json({ error: e.message }, 400); }
  });

  app.get('/api/v1/workforce/templates', (c) => c.json({ templates: workforce.listTemplates() }));
  app.post('/api/v1/projects/:id/team', async (c) => {
    const id = c.req.param('id');
    const asserted = c.req.query('projectId');
    if (asserted != null && asserted !== id) return c.json({ error: 'projectId does not match the project in the path' }, 400);
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(id)) return c.json({ error: 'project not found' }, 404);
    const b = await c.req.json().catch(() => ({}));
    try { return c.json(workforce.applyTemplate(id, b.template ?? 'standard')); } catch (e) { return c.json({ error: e.message }, 400); }
  });
  app.get('/api/v1/projects/:id/team', (c) => {
    const id = c.req.param('id');
    const asserted = c.req.query('projectId');
    if (asserted != null && asserted !== id) return c.json({ error: 'projectId does not match the project in the path' }, 400);
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(id)) return c.json({ error: 'project not found' }, 404);
    return c.json({ projectId: id, team: workforce.projectTeam(id) });
  });

  // Role-aware routing: pick capacity for a work item through a role lens.
  app.post('/api/v1/flow/:id/route-role', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, b);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    if (!b.role) return c.json({ error: 'role is required' }, 400);
    try { return c.json(routeForRole(db, item.id, b.role, { mode: b.mode, taskCategory: b.taskCategory ?? undefined })); }
    catch (e) { return c.json({ error: e.message }, 400); }
  });

  // Collaboration: publish events, item timeline, project feed. Every event is
  // bound to the explicit project; cross-project work items, causation links or
  // dedup keys are refused instead of leaking another project's event back.
  app.post('/api/v1/collab/events', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, b);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    if (b.workItemId != null && !workItemInProject(String(b.workItemId), scope.projectId)) {
      return c.json({ error: 'work item not found in the explicit project' }, 404);
    }
    if (b.causationId != null) {
      const cause = db.prepare('SELECT id, project_id FROM agent_events WHERE id = ?').get(String(b.causationId));
      if (!cause) return c.json({ error: 'causation_not_found' }, 400);
      if (cause.project_id && cause.project_id !== scope.projectId) {
        return c.json({ error: 'causation event belongs to another project' }, 400);
      }
    }
    if (b.dedupKey != null) {
      const dup = db.prepare('SELECT id, project_id FROM agent_events WHERE dedup_key = ?').get(String(b.dedupKey));
      if (dup && dup.project_id !== scope.projectId) {
        return c.json({ error: 'dedupKey is already used by another project' }, 409);
      }
    }
    try { return c.json(collab.publish({ ...b, projectId: scope.projectId }), 201); }
    catch (e) { return c.json({ error: e.message, reason: e.reason }, 400); }
  });
  app.get('/api/v1/collab/feed', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    return c.json({ projectId: scope.projectId, ...collab.feed({ projectId: scope.projectId }) });
  });
  app.get('/api/v1/flow/:id/timeline', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    return c.json({ timeline: collab.timeline(item.id) });
  });

  // --- Engineering knowledge (spec §86–§88): provider-independent, versioned,
  // portable project context. Applies to Shall Control Center itself. ---
  app.get('/api/v1/knowledge/categories', (c) => c.json({ categories: CONTEXT_CATEGORIES }));

  app.get('/api/v1/knowledge/coverage', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    return c.json({ projectId: scope.projectId, coverage: knowledge.coverage(scope.projectId) });
  });

  app.get('/api/v1/knowledge', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const category = c.req.query('category') ?? null;
    return c.json({ projectId: scope.projectId, records: knowledge.list({ projectId: scope.projectId, category }) });
  });

  app.post('/api/v1/knowledge', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      return c.json(knowledge.upsert({
        projectId: scope.projectId, category: body.category, content: body.content,
        sourceUri: body.sourceUri ?? null, classification: body.classification ?? 'internal',
      }), 201);
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  app.post('/api/v1/knowledge/:id/verify', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const record = db.prepare('SELECT id FROM knowledge_records WHERE id = ? AND project_id = ?')
      .get(c.req.param('id'), scope.projectId);
    if (!record) return c.json({ error: 'knowledge record not found in the explicit project' }, 404);
    try {
      return c.json(knowledge.verify(record.id, { evidence: body.evidence }));
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  app.get('/api/v1/knowledge/export', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    return c.json(exportKnowledgePackage(db, { projectId: scope.projectId, service: knowledge }));
  });

  app.post('/api/v1/knowledge/import', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    // A package is bound to the project named in it; refuse to write A's
    // export into B under the guise of an explicit target.
    if (body.projectId !== scope.projectId) return c.json({ error: 'package projectId must match the explicit projectId' }, 400);
    try {
      return c.json(importKnowledgePackage(db, { projectId: scope.projectId, service: knowledge, pkg: body }));
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  // --- Engineering-memory governance (additive, project-scoped) -------------
  // Existing v1 list/upsert/verify/export/import remain compatible; these
  // routes expose pin/delete/restore/search/version/retention/conflict checks.
  const knowledgeError = (c, err) => c.json(
    { error: err.message, code: err.code ?? (err instanceof KnowledgeConflictError ? 'KNOWLEDGE_CONFLICT' : 'knowledge/error') },
    err instanceof KnowledgeConflictError ? 409 : /not found/i.test(err.message) ? 404 : 400,
  );
  app.get('/api/v1/knowledge/search', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      const limit = c.req.query('limit') == null ? 50 : Number(c.req.query('limit'));
      const records = searchKnowledge(db, {
        projectId: scope.projectId, query: c.req.query('q') ?? c.req.query('query') ?? undefined,
        category: c.req.query('category') ?? undefined, includeDeleted: c.req.query('includeDeleted') === '1', limit,
      });
      return c.json({ projectId: scope.projectId, records });
    } catch (err) { return knowledgeError(c, err); }
  });
  app.get('/api/v1/knowledge/:id', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      const record = getKnowledgeRecord(db, {
        recordId: c.req.param('id'), projectId: scope.projectId,
        includeDeleted: c.req.query('includeDeleted') === '1',
      });
      return c.json(record);
    } catch (err) { return knowledgeError(c, err); }
  });
  app.patch('/api/v1/knowledge/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      const editArgs = {
        recordId: c.req.param('id'), projectId: scope.projectId,
        changedBy: c.get('authContext') ? ownerIdForRequest(c) : (body.changedBy ?? bootstrap.owner.id),
      };
      for (const key of ['content', 'sourceUri', 'classification', 'expectedDocVersion', 'expectedContentHash']) {
        if (body[key] !== undefined) editArgs[key] = body[key];
      }
      return c.json(editKnowledgeRecord(db, editArgs));
    } catch (err) { return knowledgeError(c, err); }
  });
  for (const [action, fn] of [
    ['pin', (recordId, projectId, body, actor) => pinKnowledgeRecord(db, { recordId, projectId, pinned: true, changedBy: actor })],
    ['unpin', (recordId, projectId, body, actor) => unpinKnowledgeRecord(db, { recordId, projectId, changedBy: actor })],
    ['restore', (recordId, projectId, body, actor) => restoreKnowledgeRecord(db, { recordId, projectId, changedBy: actor })],
  ]) {
    app.post(`/api/v1/knowledge/:id/${action}`, async (c) => {
      const body = await c.req.json().catch(() => ({}));
      const scope = scopedProject(c, body);
      if (scope.error) return c.json({ error: scope.error }, scope.status);
      const actor = c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id;
      try { return c.json(fn(c.req.param('id'), scope.projectId, body, actor)); }
      catch (err) { return knowledgeError(c, err); }
    });
  }
  app.post('/api/v1/knowledge/:id/delete', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      return c.json(softDeleteKnowledgeRecord(db, {
        recordId: c.req.param('id'), projectId: scope.projectId,
        reason: body.reason ?? 'owner soft-delete',
        changedBy: c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id,
      }));
    } catch (err) { return knowledgeError(c, err); }
  });
  app.post('/api/v1/knowledge/:id/retention', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      return c.json(setKnowledgeRetention(db, {
        recordId: c.req.param('id'), projectId: scope.projectId,
        retentionUntil: body.retentionUntil ?? null,
        changedBy: c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id,
      }));
    } catch (err) { return knowledgeError(c, err); }
  });
  app.get('/api/v1/knowledge/:id/versions', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try { return c.json({ projectId: scope.projectId, versions: listKnowledgeVersions(db, { recordId: c.req.param('id'), projectId: scope.projectId }) }); }
    catch (err) { return knowledgeError(c, err); }
  });
  app.post('/api/v1/knowledge/retention/apply', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      return c.json({ projectId: scope.projectId, ...applyRetention(db, { projectId: scope.projectId, dryRun: body.dryRun === true }) });
    } catch (err) { return knowledgeError(c, err); }
  });

  // --- Engineering workflow (spec §76–§79): guarded Kanban transitions. ---
  app.get('/api/v1/flow/board', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    return c.json({ projectId: scope.projectId, board: workflow.board(scope.projectId) });
  });

  app.get('/api/v1/flow/waiting', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    return c.json({ projectId: scope.projectId, waiting: workflow.waiting(scope.projectId) });
  });

  app.get('/api/v1/flow/:id/history', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    return c.json({ history: workflow.history(item.id) });
  });

  app.post('/api/v1/flow/:id/transition', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    try {
      return c.json(workflow.transition(item.id, {
        to: body.to, evidence: body.evidence ?? null,
        actor: c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.email,
        dodOverride: body.dodOverride?.by ? body.dodOverride : (body.dodOverride === true ? { by: 'owner', reason: body.dodOverrideReason ?? null } : null),
      }));
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  // --- Execution dispatch (spec §40–§47): all three gates enforced in code. ---
  app.post('/api/v1/execute/:workItemId', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('workItemId'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    // V6.4 A09: the execution's initiating principal is the verified session
    // user (never body fields), and dispatch inputs are bounded for any
    // authenticated principal that is not the instance owner: they cannot
    // spend the owner's budget authorization or self-grant owner-only policies
    // through the request body. Legacy unconfigured runtime is unchanged.
    const authContext = c.get('authContext') ?? null;
    const initiatorUserId = authContext?.principal?.userId ?? bootstrap.owner.id;
    const authenticatedNonOwner = Boolean(authContext && !authIsInstanceOwner(authContext));
    const category = body.category ?? 'B';
    if (authenticatedNonOwner) {
      if (!['A', 'B'].includes(category)) {
        return c.json({
          error: 'a shared or non-owner execution is limited to free/existing-subscription categories A/B; it does not inherit the instance owner\'s budget authorization',
          code: 'execution/budget-not-inherited',
        }, 403);
      }
      if (body.permissionProfile === 'owner-authorized') {
        return c.json({
          error: 'the owner-authorized permission profile is reserved to the instance owner; it cannot be self-granted by request body',
          code: 'execution/permission-escalation',
        }, 403);
      }
      const requestedPolicy = body.executionPolicy && typeof body.executionPolicy === 'object' && !Array.isArray(body.executionPolicy)
        ? body.executionPolicy : {};
      if (requestedPolicy.network === 'allow-explicit' || requestedPolicy.selfModification === true || requestedPolicy.allowFallback === true) {
        return c.json({
          error: 'network, self-modification and fallback execution policy escalation cannot be requested by a non-owner principal',
          code: 'execution/policy-escalation',
        }, 403);
      }
    }
    try {
      const ctx = createExecutionContext(db, {
        projectId: item.project_id, repositoryId: body.repositoryId, worktreeId: body.worktreeId,
        agentId: body.agentId, mode: 'execute', permissionProfile: body.permissionProfile,
        executionPolicy: body.executionPolicy,
      }, {
        ownerId: initiatorUserId,
        initiatorAuthorizer: authContext
          ? () => principalAuthz.check(authContext, { type: 'project', id: item.project_id, action: 'execute' }).allowed === true
          : undefined,
      });
      const result = await executor.dispatch({
        workItemId: item.id, provider: body.provider ?? 'codex', category,
        context: ctx, progress: () => {},
        environmentMode: authenticatedNonOwner ? 'isolated' : 'legacy',
      });
      const code = result.status === 'completed' ? 200 : result.status === 'blocked' ? 403 : result.status.startsWith('waiting') ? 202 : 500;
      return c.json(result, code);
    } catch (err) {
      return c.json({ error: err.message, code: err.code ?? 'execution/invalid' }, 400);
    }
  });

  // --- Onboarding (Phase 10): real readiness checklist, computed from the
  // canonical store — every item is verifiable, nothing assumed. ---
  app.get('/api/v1/onboarding/status', (c) => {
    const count = (sql) => db.prepare(sql).get().c;
    const hasActiveModel = count("SELECT COUNT(*) c FROM models WHERE lifecycle IN ('qualified','active')") > 0;
    const hasAuthProvider = count("SELECT COUNT(*) c FROM providers WHERE auth_status = 'authenticated'") > 0;
    const hasDevice = count("SELECT COUNT(*) c FROM devices WHERE state IN ('online','busy')") > 0;
    const checks = [
      { id: 'owner', label: 'Owner identity bootstrapped', done: Boolean(bootstrap.owner?.id), evidence: bootstrap.owner?.email },
      { id: 'model', label: 'At least one local model active', done: hasActiveModel, evidence: hasActiveModel ? `${count("SELECT COUNT(*) c FROM models WHERE lifecycle IN ('qualified','active')")} active` : 'run: make inference-start && ollama pull qwen3-coder:30b' },
      { id: 'provider', label: 'At least one provider authenticated', done: hasAuthProvider, evidence: hasAuthProvider ? 'codex verified' : 'run: codex login / claude auth login' },
      { id: 'device', label: 'At least one device online', done: hasDevice, evidence: hasDevice ? 'device heartbeats live' : 'optional: scripts/install-device-agent.sh install <code>' },
      { id: 'knowledge', label: 'Engineering context seeded', done: count('SELECT COUNT(*) c FROM knowledge_records') > 0, evidence: 'run: node scripts/seed-knowledge.mjs' },
    ];
    return c.json({ complete: checks.every((x) => x.done), checks });
  });

  // --- Virtual engineering org (spec §94–§97, PART XV) ---
  // Org-level endpoints resolve the owner's own organization — never the
  // active_project navigation setting.
  const orgId = () => db.prepare('SELECT org_id FROM org_members WHERE user_id = ? ORDER BY rowid LIMIT 1').get(bootstrap.owner.id)?.org_id;

  app.get('/api/v1/agents', (c) => c.json({ agents: agentOrg.list(orgId()) }));

  app.post('/api/v1/agents/bootstrap', (c) => c.json(agentOrg.bootstrapStandardOrg(orgId()), 201));

  app.get('/api/v1/flow/:id/team', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    return c.json({ team: agentOrg.team(item.id) });
  });

  app.post('/api/v1/flow/:id/assign', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    try {
      return c.json(agentOrg.assign({ agentId: body.agentId, taskRef: item.id }), 201);
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  // --- Installed AI agent discovery + checkbox onboarding. ----------------
  // GET is strictly read-only. Saving checkboxes is a separate POST; newly
  // discovered agents never become enabled without the owner's selection.
  const discoverAgents = async () => {
    let adapters = discoveryOptions?.adapters;
    if (!adapters) {
      const custom = loadCustomAdapters({ knownKeys: KNOWN_AGENT_ADAPTERS });
      adapters = mergeCustomAdapters(KNOWN_AGENT_ADAPTERS, custom);
    }
    return discoverInstalledAgents({ ...(discoveryOptions ?? {}), adapters });
  };
  const discoveryErrorStatus = (error) => String(error?.code ?? '').startsWith('custom-adapters/') ? 400 : 500;
  const ensureAgentInventory = async () => {
    const items = await discoverAgents();
    syncAgentInventory(db, items); // inventory write only; selections stay 0
    return items;
  };
  app.get('/api/v1/agent-integrations/discover', async (c) => {
    try {
      const live = await discoverAgents();
      return c.json({ agents: mergeSelections(db, live), generatedAt: new Date().toISOString(), readOnly: true });
    } catch (error) { return c.json({ error: `agent discovery failed: ${error.message}`, code: error.code ?? 'discovery/failed' }, discoveryErrorStatus(error)); }
  });
  app.get('/api/v1/agent-integrations', (c) => c.json({ agents: listAgentInventory(db) }));
  app.post('/api/v1/agent-integrations/save', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!Array.isArray(body.selected) || !body.selected.every((x) => typeof x === 'string')) {
      return c.json({ error: 'selected must be an array of discovered agent keys' }, 400);
    }
    try {
      const live = await discoverAgents();
      const saved = saveAgentSelections(db, body.selected, live);
      return c.json({
        agents: saved, verifiedAt: new Date().toISOString(),
        summary: { selected: saved.filter((a) => a.selected).length, enabled: saved.filter((a) => a.enabled).length },
      });
    } catch (error) { return c.json({ error: error.message, code: error.code ?? 'agents/save-failed' }, 400); }
  });
  app.post('/api/v1/agent-integrations/:key/test', async (c) => {
    const key = c.req.param('key');
    try {
      const live = await discoverAgents();
      const item = live.find((a) => a.key === key);
      if (!item) return c.json({ error: 'unknown agent key' }, 404);
      syncAgentInventory(db, [item]);
      const merged = listAgentInventory(db).find((a) => a.key === key);
      return c.json({ agent: merged, verifiedAt: item.lastVerifiedAt });
    } catch (error) { return c.json({ error: error.message, code: error.code ?? 'discovery/failed' }, discoveryErrorStatus(error)); }
  });
  app.post('/api/v1/agent-integrations/:key/enable', (c) => {
    try { return c.json({ agent: setAgentEnabled(db, c.req.param('key'), true) }); }
    catch (error) { return c.json({ error: error.message }, 409); }
  });
  app.post('/api/v1/agent-integrations/:key/disable', (c) => {
    try { return c.json({ agent: setAgentEnabled(db, c.req.param('key'), false) }); }
    catch (error) { return c.json({ error: error.message }, 404); }
  });
  app.delete('/api/v1/agent-integrations/:key', (c) => c.json(removeAgentRegistration(db, c.req.param('key'))));

  // --- Honest handoff integration for interactive providers (DeepSeek). ---
  // These endpoints never claim automation: the owner opens the provider,
  // carries the structured task package, and explicitly imports the result.
  app.post('/api/v1/handoffs', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.projectId) return c.json({ error: 'projectId is required for a handoff' }, 400);
    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(body.projectId);
    if (!project) return c.json({ error: 'project not found' }, 404);
    const agentKey = body.agentKey ?? 'deepseek';
    try {
      if (!listAgentInventory(db).some((a) => a.key === agentKey)) await ensureAgentInventory();
      const handoff = handoffs.create({
        projectId: project.id, agentKey, promptText: body.promptText, mode: body.mode ?? 'ask', repositoryId: body.repositoryId ?? null,
      });
      return c.json(handoff, 201);
    } catch (error) { return c.json({ error: error.message }, 400); }
  });
  app.get('/api/v1/handoffs', (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'projectId is required to list handoffs' }, 400);
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ projectId, handoffs: handoffs.list(projectId) });
  });
  app.get('/api/v1/handoffs/summary', (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'projectId is required for a handoff summary' }, 400);
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json(handoffs.summary(projectId));
  });
  app.get('/api/v1/handoffs/:id', (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'projectId is required' }, 400);
    const handoff = handoffs.get(c.req.param('id'), projectId);
    return handoff ? c.json(handoff) : c.json({ error: 'handoff not found in the explicit project' }, 404);
  });
  app.get('/api/v1/handoffs/:id/export', (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'projectId is required to export a handoff' }, 400);
    try {
      const exported = handoffs.exportMarkdown(c.req.param('id'), { projectId });
      if (c.req.query('download') === '1') {
        return new Response(exported.markdown, {
          status: 200,
          headers: {
            'content-type': exported.mime,
            'content-disposition': `attachment; filename="${exported.filename}"`,
            'x-content-sha256': exported.sha256,
          },
        });
      }
      return c.json(exported);
    } catch (error) { return c.json({ error: error.message }, /not found/.test(error.message) ? 404 : 400); }
  });
  app.post('/api/v1/handoffs/:id/import', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.projectId) return c.json({ error: 'projectId is required' }, 400);
    try { return c.json(handoffs.importResult(c.req.param('id'), { projectId: body.projectId, resultText: body.resultText, replace: body.replace === true })); }
    catch (error) { return c.json({ error: error.message }, /not found/.test(error.message) ? 404 : 400); }
  });
  app.post('/api/v1/handoffs/:id/cancel', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.projectId) return c.json({ error: 'projectId is required' }, 400);
    try { return c.json(handoffs.cancel(c.req.param('id'), body.projectId)); }
    catch (error) { return c.json({ error: error.message }, /not found/.test(error.message) ? 404 : 409); }
  });
  app.post('/api/v1/handoffs/:id/open', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.projectId) return c.json({ error: 'projectId is required' }, 400);
    const handoff = handoffs.get(c.req.param('id'), body.projectId);
    if (!handoff) return c.json({ error: 'handoff not found in the explicit project' }, 404);
    if (handoff.agentKey !== 'deepseek') return c.json({ opened: false, reason: 'direct open is implemented for the DeepSeek Harness handoff only' }, 409);
    if (openProvider) {
      try { return c.json(await openProvider('deepseek', handoff)); }
      catch (error) { return c.json({ opened: false, reason: error.message }, 502); }
    }
    if (process.platform !== 'darwin') return c.json({ opened: false, reason: 'direct open is supported on macOS only; open DeepSeek Harness manually' }, 409);
    const inventory = listAgentInventory(db).find((a) => a.key === 'deepseek');
    if (!inventory?.installed) return c.json({ opened: false, reason: 'DeepSeek Harness is not installed at the discovered location' }, 409);
    const opened = await new Promise((resolve) => {
      const child = spawn('open', ['-a', 'DeepSeek Harness'], { stdio: 'ignore' });
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0));
    });
    return c.json({ opened, reason: opened ? null : 'macOS did not open DeepSeek Harness' }, opened ? 200 : 502);
  });

  // --- Integrations Center (spec §40, §119, §154): commercial LLM providers,
  // cloud providers, remote access and storage — live-checked, never assumed. ---
  app.get('/api/v1/integrations', async (c) => c.json(await integrations.full()));

  // --- Provider adapter contract (REQ-015, spec §40): formal capabilities +
  // compliance evaluated against the LIVE providers table. ---
  app.get('/api/v1/integrations/adapters', (c) => {
    const rows = Object.fromEntries(db.prepare('SELECT kind, auth_status, eligibility_json FROM providers').all().map((r) => [r.kind, r]));
    return c.json({
      adapters: PROVIDER_ADAPTERS.map((a) => ({ ...a, live: evaluateAdapter(a, rows[a.kind] ?? null) })),
    });
  });

  app.post('/api/v1/integrations/providers/:kind/refresh', async (c) => {
    const def = LLM_PROVIDERS.find((d) => d.kind === c.req.param('kind'));
    if (!def) return c.json({ error: 'unknown provider kind' }, 404);
    return c.json(await integrations.providerStatus(def));
  });

  // Browser sign-in orchestration: the shell launches each provider's own CLI
  // login flow and surfaces the auth URL / device code in the UI. Credentials
  // stay inside the provider CLI — they never pass through this app.
  const logins = new LoginSessions({
    spawner: loginSpawner ?? undefined,
    onSettled: async (kind) => {
      const def = LLM_PROVIDERS.find((d) => d.kind === kind);
      if (def) await integrations.providerStatus(def);
    },
  });

  app.post('/api/v1/integrations/providers/:kind/connect', (c) => {
    try {
      return c.json(logins.start(c.req.param('kind')), 202);
    } catch (err) {
      return c.json({ error: err.message }, 404);
    }
  });

  app.get('/api/v1/integrations/providers/:kind/connect', (c) => c.json(logins.snapshot(c.req.param('kind'))));

  // --- Cockpit manager (spec §15): start/stop the Cezar orchestration
  // cockpit from the shell and embed it in a tab instead of a new page. ---
  let cockpitProc = null;
  const cockpitUrl = process.env.SHALL_COCKPIT_URL || 'http://localhost:5467/p/cezar/';
  const cockpitUp = async () => {
    try { const r = await fetch('http://localhost:5467/p/cezar/', { signal: AbortSignal.timeout(2500) }); return r.ok; }
    catch { return false; }
  };
  app.get('/api/v1/cockpit/status', async (c) => c.json({ running: await cockpitUp(), url: cockpitUrl, managedPid: cockpitProc?.pid ?? null }));

  app.post('/api/v1/cockpit/start', async (c) => {
    if (await cockpitUp()) return c.json({ running: true, url: cockpitUrl, note: 'already running' });
    if (!cockpitProc) {
      cockpitProc = spawn('npm', ['run', 'dev'], {
        cwd: join(SOURCE_ROOT, 'vendor', 'cezar'),
        env: { ...process.env, CEZ_API_PORT: '5467' },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true, // own process group so Stop kills the whole vite tree, not just npm
      });
      cockpitProc.on('close', () => { cockpitProc = null; });
      cockpitProc.on('error', () => { cockpitProc = null; });
    }
    for (let i = 0; i < 30 && !(await cockpitUp()); i++) await new Promise((r) => setTimeout(r, 1000));
    const running = await cockpitUp();
    return c.json({ running, url: cockpitUrl }, running ? 200 : 202);
  });

  app.post('/api/v1/cockpit/stop', async (c) => {
    if (cockpitProc) {
      try { process.kill(-cockpitProc.pid, 'SIGTERM'); } catch { /* group kill unavailable */ }
      cockpitProc.kill?.();
      // Fallback: grandchildren can escape the group (npm wrappers); the
      // --port 5467 marker uniquely identifies what THIS shell started.
      spawn('pkill', ['-TERM', '-f', 'vendor/cezar.*--port 5467'], { stdio: 'ignore' });
      cockpitProc = null;
    }
    return c.json({ stopped: true, note: 'only the cockpit started from this shell is stopped; externally started instances are left alone' });
  });

  // --- Kanban board data (spec §76–§79): full item lists per stage, plus the
  // soft-deleted column. Deleted rows keep their history for audit (§163). ---
  app.get('/api/v1/flow/board-full', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const rows = db.prepare(`SELECT id, title, kind, stage, priority, classification, created_at
      FROM work_items WHERE project_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 200`).all(scope.projectId);
    const stages = {};
    for (const r of rows) (stages[r.stage] ??= []).push(r);
    const deleted = db.prepare(`SELECT id, title, kind, stage, priority, deleted_at, deleted_reason
      FROM work_items WHERE project_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 50`).all(scope.projectId);
    return c.json({ projectId: scope.projectId, stages, deleted, total: rows.length });
  });

  // --- Work item detail: full record + transition history + assigned team. ---
  app.get('/api/v1/flow/:id', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    const { acceptance_json, ...rest } = item;
    return c.json({
      item: { ...rest, acceptance: acceptance_json ? JSON.parse(acceptance_json) : null },
      history: workflow.history(item.id),
      team: agentOrg.team(item.id),
      routing: latestDecision(db, item.id),
      dod: definitionOfDone(db, item.id),
    });
  });

  app.get('/api/v1/flow/:id/dod', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    try { return c.json(definitionOfDone(db, item.id)); }
    catch (err) { return c.json({ error: err.message }, 404); }
  });

  // --- Intelligent routing (REQ-012/017/020): compute and durably record a
  // provider/model/device decision from live eligibility. Never assumes. ---
  app.post('/api/v1/flow/:id/route', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    try {
      return c.json(route(db, item.id, { taskCategory: body.taskCategory ?? undefined }), 201);
    } catch (err) {
      return c.json({ error: err.message }, /not found/.test(err.message) ? 404 : 400);
    }
  });
  app.get('/api/v1/flow/:id/routing', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    const d = latestDecision(db, item.id);
    if (!d) return c.json({ error: 'no routing decision recorded yet' }, 404);
    return c.json(d);
  });

  // --- Soft delete / restore. Deletion is owner-managed and reversible. ---
  app.post('/api/v1/flow/:id/delete', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    if (item.deleted_at) return c.json({ error: 'already deleted' }, 409);
    db.prepare("UPDATE work_items SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), deleted_reason = ? WHERE id = ?").run(body.reason ?? null, item.id);
    return c.json({ deleted: true, id: item.id });
  });

  app.post('/api/v1/flow/:id/restore', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    if (!item.deleted_at) return c.json({ error: 'not deleted' }, 409);
    db.prepare('UPDATE work_items SET deleted_at = NULL, deleted_reason = NULL WHERE id = ?').run(item.id);
    return c.json({ restored: true, id: item.id });
  });

  // --- Backlog generation (spec §47–§50): decompose an initiative/epic/feature
  // into child backlog items. Deterministic rule templates are the baseline;
  // when a local model is installed, a free local-LLM pass suggests extra
  // items. Assistance is advisory and runs entirely on this machine ($0). ---
  const localAssist = async (prompt) => {
    const list = await new Promise((resolve) => {
      let p;
      try { p = spawn(OLLAMA_BIN, ['list'], { stdio: ['ignore', 'pipe', 'pipe'], env: OLLAMA_ENV }); } catch { return resolve(null); }
      let buf = '';
      p.stdout.on('data', (d) => { buf += d; });
      p.on('error', () => resolve(null));
      p.on('close', (code) => resolve(code === 0 ? buf : null));
      setTimeout(() => { try { p.kill(); } catch { /* gone */ } resolve(null); }, 8_000);
    });
    const model = list?.trim().split('\n').slice(1).filter(Boolean).map(l => l.split(/\s+/)[0])
      .find(n => n && !/^embed/i.test(n));
    if (!model) throw new Error('no local model installed');
    return await new Promise((resolve, reject) => {
      const p = spawn(OLLAMA_BIN, ['run', model, prompt], { stdio: ['ignore', 'pipe', 'pipe'], env: OLLAMA_ENV });
      let buf = '';
      p.stdout.on('data', (d) => { buf += d; });
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve(buf) : reject(new Error(`ollama exited ${code}`))));
      setTimeout(() => { try { p.kill(); } catch { /* gone */ } reject(new Error('assist timed out')); }, 60_000);
    });
  };
  app.post('/api/v1/flow/:id/decompose', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const item = workItemInProject(c.req.param('id'), scope.projectId);
    if (!item) return c.json({ error: 'work item not found in the explicit project' }, 404);
    try {
      const result = await decompose(db, item.id, {
        assist: body.assist === false ? undefined : localAssist,
        maxChildren: body.maxChildren,
      });
      return c.json(result, result.skipped ? 200 : 201);
    } catch (err) {
      return c.json({ error: err.message }, /not found/.test(err.message) ? 404 : 400);
    }
  });

  // --- Open-source LLM discovery (spec §56–§67): live HuggingFace search with
  // hardware-fit comparison against THIS machine, eligibility gates, and
  // catalog ingest. Never estimates a benchmark score. ---
  app.post('/api/v1/models/discover', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const query = (body.query ?? '').trim();
    if (!query) return c.json({ error: 'query is required' }, 400);
    const device = { totalMemBytes: totalmem(), freeDiskBytes: statfsSync('/').free };
    let candidates;
    try {
      candidates = await searchHuggingFace({ query: `${query} gguf`, limit: Math.min(body.limit ?? 10, 25) });
    } catch (err) {
      return c.json({ error: `search failed: ${err.message}` }, 502);
    }
    const paramSize = (id) => {
      const m = id.match(/(\d+(?:\.\d+)?)\s*[x×]?\s*([0-9]+)?\s*b(?:illion)?(?:-|_|$|[a-zA-Z])/i) ?? id.match(/(\d+(?:\.\d+)?)b/i);
      return m ? parseFloat(m[1]) * (m[2] ? parseFloat(m[2]) : 1) : null;
    };
    const comparison = candidates.map((m) => {
      const paramsB = paramSize(m.identifier);
      // rough q4 weights estimate: ~0.56 bytes/param — fit is an estimate, labeled as such
      const weightsBytes = paramsB ? paramsB * 1e9 * 0.56 : null;
      const fit = weightsBytes ? assessHardwareFit({ weightsBytes, device }) : { fit: 'requires_benchmarking', reason: 'parameter size not detectable from the repo id' };
      const evaln = evaluateEligibility({
        provenanceUrl: m.officialUrl, license: m.license, commercialOk: m.license ? !/non.?commercial|cc-by-nc/i.test(m.license) : false,
        distributionSource: 'huggingface.co', scannedForCode: m.tags.includes('gguf'), hasPickle: m.tags.includes('pickle'),
        runtimeAvailable: true, hardwareFit: fit.fit, installAuthorized: false, budgetCents: 0,
      });
      return {
        identifier: m.identifier, publisher: m.publisher, license: m.license ?? 'unknown',
        officialUrl: m.officialUrl, paramsBillions: paramsB, estimatedWeightsGiB: weightsBytes ? Math.round(weightsBytes / 2 ** 30 * 10) / 10 : null,
        hardwareFit: fit.fit, hardwareReason: fit.reason,
        gatesPassed: evaln.gates.filter((g) => g.status === 'pass').length, gatesTotal: evaln.gates.length,
        blockedBy: evaln.gates.filter((g) => g.status === 'fail').map((g) => g.gate),
      };
    });
    const discovery = new DiscoveryService(db);
    const ing = discovery.ingest(candidates);
    return c.json({ comparison, ingested: ing, searchedAt: new Date().toISOString(), deviceGiB: Math.round(totalmem() / 2 ** 30) });
  });

  // --- Local model installs (spec §63): owner-confirmed in the UI, executed on
  // the owner behalf by the Control Center through the real ollama CLI. Jobs are
  // in-memory; progress is parsed from actual CLI output, never simulated. ---
  const installJobs = new Map();
  const runtimeErrorStatus = (error) => /timeout/.test(error?.code ?? '') ? 504
    : /http-/.test(error?.code ?? '') ? 502
      : /confirmation_required/.test(error?.code ?? '') ? 409 : 400;
  const runtimeUnavailable = (c) => c.json({ error: 'Ollama runtime endpoint is not configured or is not loopback-only', code: 'runtime/unavailable' }, 503);
  // V6.5 Settings → Models: installed-model detection/toggles + the curated
  // marketplace installer. Shares the existing in-memory installJobs map and
  // the existing GET /api/v1/models/install/:jobId poll route.
  const modelMarketplace = createModelMarketplace({
    db, ollamaRuntime, installJobs,
    spawnImpl: modelInstallerSpawn ?? spawn, ollamaBin: OLLAMA_BIN, ollamaEnv: OLLAMA_ENV,
    hardwareFacts: modelMarketplaceHardware, dataDir: runtimeDataDir,
  });
  const marketplaceErrorResponse = (c, error) => {
    if (error instanceof ModelMarketplaceError) {
      const body = { error: error.message, code: error.code };
      if (error.jobId) body.jobId = error.jobId;
      return c.json(body, error.status);
    }
    return c.json({ error: error.message, code: error.code ?? 'runtime/error' }, runtimeErrorStatus(error));
  };
  app.get('/api/v1/runtime/ollama/health', async (c) => {
    if (!ollamaRuntime) return runtimeUnavailable(c);
    return c.json(await ollamaRuntime.health());
  });
  app.get('/api/v1/runtime/ollama/models', async (c) => {
    if (!ollamaRuntime) return runtimeUnavailable(c);
    try {
      const [health, installed, running] = await Promise.all([
        ollamaRuntime.health(), ollamaRuntime.listInstalledModels(), ollamaRuntime.runningModels().catch(() => []),
      ]);
      return c.json({ runtime: health, installed, running });
    } catch (error) { return c.json({ error: error.message, code: error.code ?? 'runtime/error' }, runtimeErrorStatus(error)); }
  });
  app.get('/api/v1/runtime/ollama/show', async (c) => {
    if (!ollamaRuntime) return runtimeUnavailable(c);
    const name = c.req.query('name');
    if (!name) return c.json({ error: 'name query parameter is required' }, 400);
    try { return c.json(await ollamaRuntime.showModel(name)); }
    catch (error) { return c.json({ error: error.message, code: error.code ?? 'runtime/error' }, runtimeErrorStatus(error)); }
  });
  app.post('/api/v1/runtime/ollama/load', async (c) => {
    if (!ollamaRuntime) return runtimeUnavailable(c);
    const body = await c.req.json().catch(() => ({}));
    const contextWindow = body.contextWindow === undefined
      ? DEFAULT_OLLAMA_LOAD_CONTEXT_WINDOW
      : body.contextWindow;
    try {
      const loaded = await ollamaRuntime.loadModel(body.name, { contextWindow, keepAlive: body.keepAlive });
      modelRelease?.markLoadedByShall(body.name);
      return c.json(loaded);
    }
    catch (error) { return c.json({ error: error.message, code: error.code ?? 'runtime/error' }, runtimeErrorStatus(error)); }
  });
  app.post('/api/v1/runtime/ollama/unload', async (c) => {
    if (!ollamaRuntime) return runtimeUnavailable(c);
    const body = await c.req.json().catch(() => ({}));
    try {
      const unloaded = await ollamaRuntime.unloadModel(body.name);
      modelRelease?.markUnloaded(body.name);
      return c.json(unloaded);
    }
    catch (error) { return c.json({ error: error.message, code: error.code ?? 'runtime/error' }, runtimeErrorStatus(error)); }
  });
  app.post('/api/v1/runtime/ollama/remove', async (c) => {
    if (!ollamaRuntime) return runtimeUnavailable(c);
    const body = await c.req.json().catch(() => ({}));
    try {
      const removed = await ollamaRuntime.removeModel(body.name, { confirm: body.confirm });
      modelRelease?.markUnloaded(body.name);
      return c.json(removed);
    }
    catch (error) { return c.json({ error: error.message, code: error.code ?? 'runtime/error' }, runtimeErrorStatus(error)); }
  });
  app.get('/api/v1/models/installed-local', async (c) => {
    if (ollamaRuntime) {
      const formatBytes = (n) => n == null ? null : n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.round(n / 2 ** 20)} MB`;
      try {
        const health = await ollamaRuntime.health();
        if (health.ok) {
          const [models, running] = await Promise.all([
            ollamaRuntime.listInstalledModels(), ollamaRuntime.runningModels().catch(() => []),
          ]);
          const installed = models.map((m) => ({
            name: m.name, size: formatBytes(m.sizeBytes), sizeBytes: m.sizeBytes, modified: m.modifiedAt ?? null,
            digest: m.digest ?? null, quantization: m.quantization ?? null,
          }));
          return c.json({ installed, running, runtime: health });
        }
        return c.json({ installed: [], running: [], runtime: health, note: 'Ollama runtime unreachable' });
      } catch (error) { return c.json({ installed: [], running: [], note: error.message }); }
    }
    const out = await new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      let p;
      try { p = spawn(OLLAMA_BIN, ['list'], { stdio: ['ignore', 'pipe', 'pipe'], env: OLLAMA_ENV }); } catch { return done(null); }
      let buf = '';
      p.stdout.on('data', (d) => { buf += d; });
      p.on('error', () => done(null));
      p.on('close', (code) => done(code === 0 ? buf : null));
      setTimeout(() => { try { p.kill(); } catch { /* already gone */ } done(null); }, 10_000);
    });
    if (out == null) return c.json({ installed: [], note: 'ollama CLI unavailable' });
    const installed = out.trim().split('\n').slice(1).filter(Boolean).map((line) => {
      const cols = line.split(/\s{2,}/);
      return { name: cols[0], size: cols[2] ?? null, modified: cols.slice(3).join(' ') || null };
    }).filter((m) => m.name);
    return c.json({ installed });
  });

  app.post('/api/v1/models/sync-local', async (c) => {
    if (!ollamaRuntime) return runtimeUnavailable(c);
    try { return c.json(await modelMarketplace.syncInstalled()); }
    catch (error) { return c.json({ error: error.message, code: error.code ?? 'runtime/error' }, runtimeErrorStatus(error)); }
  });
  app.post('/api/v1/models/install', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const identifier = String(body.identifier ?? '').trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(identifier)) return c.json({ error: 'identifier must look like publisher/repo' }, 400);
    for (const j of installJobs.values()) if (j.identifier === identifier && j.status === 'running') return c.json({ error: 'install already running for this model', jobId: j.id }, 409);
    const id = `inst_${randomUUID().slice(0, 8)}`;
    const job = { id, identifier, command: `ollama pull hf.co/${identifier}`, status: 'running', percent: 0, tail: '', startedAt: new Date().toISOString() };
    installJobs.set(id, job);
    const p = spawn(OLLAMA_BIN, ['pull', `hf.co/${identifier}`], { stdio: ['ignore', 'pipe', 'pipe'], env: OLLAMA_ENV });
    const onData = (d) => {
      const s = d.toString();
      job.tail = (job.tail + s).slice(-400);
      const m = [...s.matchAll(/(\d{1,3})%/g)].pop();
      if (m) job.percent = Math.min(100, parseInt(m[1], 10));
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', (err) => { job.status = 'failed'; job.tail = String(err); job.finishedAt = new Date().toISOString(); });
    p.on('close', (code) => { job.status = code === 0 ? 'done' : 'failed'; if (code === 0) job.percent = 100; job.finishedAt = new Date().toISOString(); });
    return c.json({ jobId: id, command: job.command }, 202);
  });

  app.get('/api/v1/models/install/:jobId', (c) => {
    const job = installJobs.get(c.req.param('jobId'));
    if (!job) return c.json({ error: 'unknown job' }, 404);
    return c.json(job);
  });

  // --- V6.5 Settings → Models. Owner-only by the existing auth gate default
  // (the session gate returns 401 without a session when auth is configured;
  // signed-in non-owners fail closed with authz/route-not-wired because these
  // instance-level catalog rows carry no per-account scope column).
  //
  // GET performs an idempotent installed-model detection/upsert so "open the
  // page" auto-refreshes. Existing rows keep their lifecycle (disabled stays
  // disabled). No Ollama install/remove is called by GET.
  app.get('/api/v1/settings/models', async (c) => {
    try { return c.json(await modelMarketplace.getSettingsView()); }
    catch (error) { return marketplaceErrorResponse(c, error); }
  });

  // Manual "Refresh / Auto-detect": re-reads Ollama's installed list, upserts
  // newly found rows, preserves disabled, then returns the fresh settings view.
  app.post('/api/v1/settings/models/sync', async (c) => {
    if (!ollamaRuntime) return runtimeUnavailable(c);
    try {
      const sync = await modelMarketplace.syncInstalled();
      return c.json({ ...(await modelMarketplace.getSettingsView()), sync });
    } catch (error) { return marketplaceErrorResponse(c, error); }
  });

  // Curated allowlist install only. Starts the real `ollama pull <name>` via
  // the injected spawn seam; the returned jobId is polled on the existing
  // GET /api/v1/models/install/:jobId route. Non-allowlisted names never spawn.
  app.post('/api/v1/settings/models/install', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const job = modelMarketplace.installModel(body.name ?? body.identifier);
      if (job.status === 'failed') return c.json({ error: job.error, code: 'models/install-failed', jobId: job.id, job }, 400);
      return c.json({ jobId: job.id, name: job.name, status: job.status, command: job.command }, 202);
    } catch (error) {
      if (error instanceof ModelMarketplaceError && error.jobId) return c.json({ error: error.message, code: error.code, jobId: error.jobId }, error.status);
      return marketplaceErrorResponse(c, error);
    }
  });

  // Toggle an installed model's persisted lifecycle: active/qualified →
  // disabled, disabled → active. The handler re-checks the live installed list,
  // so unknown/fake/not-installed models are refused. A successful disable
  // immediately makes the existing invocation checks reject the model id.
  app.post('/api/v1/settings/models/:name/toggle', async (c) => {
    let name = c.req.param('name');
    try { name = decodeURIComponent(name); } catch { /* keep the raw param and let validation refuse it */ }
    try { return c.json(await modelMarketplace.toggleInstalled(name)); }
    catch (error) { return marketplaceErrorResponse(c, error); }
  });

  // --- V3.0 product layer: conversations, backlogs, verified progress, actions ---
  const productError = (c, error) => c.json({ error: error.message }, /not found/i.test(error.message) ? 404 : 400);
  // V5 swarm-wiring route helpers. projectId stays optional on item GETs for
  // backwards compatibility, but when supplied (even as an empty string) it
  // must match the loaded row's project, so no cross-project read slips by.
  const queryProjectId = (c) => { const value = c.req.query('projectId'); return value === undefined ? null : value; };
  const inQueryProject = (row, projectId) => Boolean(row) && (projectId === null || row.projectId === projectId);
  // requiredMetrics accepts comma-separated and/or repeated query params; an
  // absent/empty param means "not supplied" (service default applies).
  const queryMetrics = (c) => {
    const raw = c.req.queries('requiredMetrics');
    if (!raw || raw.length === 0) return null;
    const metrics = raw.flatMap((value) => String(value).split(',')).map((value) => value.trim()).filter(Boolean);
    return metrics.length ? metrics : null;
  };
  // V5 Wave-2 swarm-wiring helpers (reality receipts, autopilot execution,
  // mission execution ledger, memory bundles/retrieval, product-intelligence
  // snapshots). Explicit project scope, bounded query parsing and server-side
  // actor labels live here so the route bodies stay small and consistent.
  //
  // Optional project scope for item routes: projectId stays optional for
  // backwards compatibility, but when supplied (query or body, even as an
  // empty string) it must agree with the loaded row's persisted project.
  const scopeErrorFor = (c, row, body, notFoundMessage) => {
    const q = c.req.query('projectId');
    const b = body && typeof body === 'object' && Object.prototype.hasOwnProperty.call(body, 'projectId') ? body.projectId : undefined;
    if (b !== undefined && typeof b !== 'string') return { status: 400, error: 'projectId must be text' };
    if (q !== undefined && b !== undefined && q !== b) return { status: 400, error: 'projectId in query and body must match' };
    const explicit = b ?? q;
    if (explicit !== undefined && (row?.projectId ?? null) !== explicit) return { status: 404, error: notFoundMessage };
    return null;
  };
  // Project-scoped reads (product-intelligence snapshot reads, memory retrieve)
  // require an explicit projectId: missing/blank -> 400, unknown -> 404.
  const requiredProjectQuery = (c) => {
    const raw = c.req.query('projectId');
    if (raw === undefined || raw.trim() === '') return { status: 400, error: 'projectId is required for this project-scoped operation' };
    return explicitProject(raw);
  };
  const optionalQueryValue = (c, name) => {
    const value = c.req.query(name);
    return value === undefined || value === '' ? null : value;
  };
  const boundedLimitQuery = (c, max) => {
    const raw = c.req.query('limit');
    if (raw === undefined || raw === '') return { limit: undefined };
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > max) return { status: 400, error: `limit must be an integer between 1 and ${max}` };
    return { limit: value };
  };
  // Mission execution actor binding. The local runtime authenticates a single
  // owner principal (bootstrap.owner); request-body actors are never trusted.
  // Owner-only operations act as the persisted mission owner label (fallback
  // 'owner', exactly as MissionService resolves it). Worker-only operations
  // act as the step's persisted assignee (server-side assignment state), and
  // verification is bound to the mission owner when it is independent of the
  // assignee. The single-principal runtime cannot authenticate a second human.
  const missionOwnerActor = (mission) => (typeof mission?.owner === 'string' ? mission.owner.trim() : '') || 'owner';
  const missionStep = (mission, stepKey) => mission?.execution?.steps?.find((step) => step.key === stepKey) ?? null;
  // Raw memory-import body cap, checked before JSON parsing. Defaults to the
  // service bundle cap (64 MiB); an env override may only tighten it.
  const memoryImportBodyLimit = (() => {
    const override = Number(process.env.SHALL_MEMORY_IMPORT_MAX_BYTES ?? '');
    return Number.isInteger(override) && override > 0 && override < MEMORY_EXPORT_LIMITS.maxBundleBytes ? override : MEMORY_EXPORT_LIMITS.maxBundleBytes;
  })();

  app.get('/api/v1/conversations', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      let rows = conversations.list({
        projectId: scope.projectId, includeArchived: c.req.query('includeArchived') === '1',
        includeDeleted: c.req.query('includeDeleted') === '1', search: c.req.query('q') ?? null,
      });
      // V6.4 A05: list/search is w58-filtered by accessible conversation ids
      // (which excludes archived/deleted conversations even when the legacy
      // includeArchived/includeDeleted flags are set). The list has no page
      // window, so filtering before returning is the full filtered result.
      const authContext = c.get('authContext') ?? null;
      if (authContext) {
        const allowed = new Set(authzAccessibleIds(authContext, 'conversation', 'read'));
        rows = rows.filter((conversation) => allowed.has(conversation.id));
      }
      return c.json({
        projectId: scope.projectId,
        conversations: rows,
      });
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/conversations', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.projectId) return c.json({ error: 'projectId is required' }, 400);
    try { return c.json(conversations.create(body), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/conversations/:id/messages', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      // V7 E3 fix: message history is readable beyond the legacy 500-row cap.
      // Oldest-first ordering (created_at ASC, rowid ASC) and the message
      // object shape are unchanged. Offset is the simple ordinal walk; the
      // opaque cursor is a keyset anchor (created_at, rowid) so rows appended
      // while paging cannot duplicate or skip an existing message. All page
      // fields are additive next to conversation/messages.
      const rawLimit = c.req.query('limit');
      const rawOffset = c.req.query('offset');
      const rawCursor = c.req.query('cursor');
      const limit = rawLimit === undefined || rawLimit === '' ? 200 : Number(rawLimit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        return c.json({ error: 'limit must be an integer between 1 and 500' }, 400);
      }
      const offsetParam = rawOffset === undefined || rawOffset === '' ? null : Number(rawOffset);
      if (offsetParam !== null && (!Number.isSafeInteger(offsetParam) || offsetParam < 0)) {
        return c.json({ error: 'offset must be a non-negative integer' }, 400);
      }
      let cursor = null;
      if (rawCursor !== undefined && rawCursor !== '') {
        try {
          if (typeof rawCursor === 'string' && rawCursor.length <= 512) {
            const parsed = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8'));
            if (parsed && parsed.v === 1 && typeof parsed.c === 'string' && Number.isSafeInteger(parsed.r) && parsed.r >= 0) cursor = parsed;
          }
        } catch { /* invalid cursor is refused below */ }
        if (!cursor) return c.json({ error: 'cursor is invalid' }, 400);
        if (offsetParam !== null) return c.json({ error: 'cursor and offset cannot be combined' }, 400);
      }
      const conversationId = c.req.param('id');
      const conversation = conversations.get(conversationId, scope.projectId);
      if (!conversation) throw new Error('conversation not found');
      const total = db.prepare('SELECT COUNT(*) c FROM prompt_runs WHERE conversation_id = ? AND project_id = ?')
        .get(conversationId, scope.projectId).c;
      let rows;
      let offset;
      if (cursor) {
        rows = db.prepare(`SELECT * FROM prompt_runs WHERE conversation_id = ? AND project_id = ?
          AND (created_at > ? OR (created_at = ? AND rowid > ?))
          ORDER BY created_at ASC, rowid ASC LIMIT ?`)
          .all(conversationId, scope.projectId, cursor.c, cursor.c, cursor.r, limit);
        offset = db.prepare(`SELECT COUNT(*) c FROM prompt_runs WHERE conversation_id = ? AND project_id = ?
          AND (created_at < ? OR (created_at = ? AND rowid <= ?))`)
          .get(conversationId, scope.projectId, cursor.c, cursor.c, cursor.r).c;
      } else {
        offset = offsetParam ?? 0;
        rows = db.prepare(`SELECT * FROM prompt_runs WHERE conversation_id = ? AND project_id = ?
          ORDER BY created_at ASC, rowid ASC LIMIT ? OFFSET ?`)
          .all(conversationId, scope.projectId, limit, offset);
      }
      const hasMore = offset + rows.length < total;
      let nextCursor = null;
      if (hasMore && rows.length) {
        const last = rows[rows.length - 1];
        const rid = db.prepare('SELECT rowid AS rid FROM prompt_runs WHERE id = ? AND conversation_id = ? AND project_id = ?')
          .get(last.id, conversationId, scope.projectId)?.rid;
        if (rid !== undefined) nextCursor = Buffer.from(JSON.stringify({ v: 1, c: last.created_at, r: rid }), 'utf8').toString('base64url');
      }
      return c.json({
        conversation,
        messages: rows.map((r) => ({
          ...r,
          steps: parseJsonLoose(r.steps_json || '[]', []),
          output_html: r.output_text ? (() => { try { return renderMarkdownSafe(r.output_text); } catch { return null; } })() : null,
          attachments: db.prepare('SELECT id, filename, mime, size_bytes, sha256 FROM attachments WHERE prompt_run_id = ? AND project_id = ? ORDER BY created_at').all(r.id, scope.projectId),
          toolSelection: promptToolSelectionView(r),
        })),
        total,
        limit,
        offset,
        hasMore,
        nextOffset: hasMore ? offset + rows.length : null,
        nextCursor,
      });
    } catch (error) { return productError(c, error); }
  });
  app.patch('/api/v1/conversations/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try { return c.json(conversations.update(c.req.param('id'), scope.projectId, body)); } catch (error) { return productError(c, error); }
  });
  for (const [action, handler] of [
    ['delete', (id, pid) => conversations.delete(id, pid)],
    ['restore', (id, pid) => conversations.restore(id, pid)],
    ['pin', (id, pid, body) => conversations.update(id, pid, { pinned: body.pinned !== false })],
    ['unpin', (id, pid) => conversations.update(id, pid, { pinned: false })],
    ['archive', (id, pid) => conversations.update(id, pid, { archived: true })],
    ['unarchive', (id, pid) => conversations.update(id, pid, { archived: false })],
    ['read', (id, pid) => conversations.update(id, pid, { lastReadAt: new Date().toISOString() })],
  ]) {
    app.post(`/api/v1/conversations/:id/${action}`, async (c) => {
      const body = await c.req.json().catch(() => ({}));
      const scope = scopedProject(c, body);
      if (scope.error) return c.json({ error: scope.error }, scope.status);
      try { return c.json(handler(c.req.param('id'), scope.projectId, body)); } catch (error) { return productError(c, error); }
    });
  }

  app.get('/api/v1/backlogs', (c) => {
    try {
      return c.json({
        backlogs: backlogListForRequest(c, {
          scopeType: c.req.query('scopeType') ?? null, scopeId: c.req.query('scopeId') ?? null,
          includeArchived: c.req.query('includeArchived') === '1',
        }),
      });
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/backlogs', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(backlogs.create(body), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/backlogs/reorder', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const rows = backlogs.reorder(body.ids);
      return c.json({ backlogs: rows.map((row) => backlogGetForRequest(c, row.id) ?? backlogListView(c, row)) });
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/backlogs/:id', (c) => {
    const item = backlogGetForRequest(c, c.req.param('id'));
    return item ? c.json(item) : c.json({ error: 'backlog not found' }, 404);
  });
  app.patch('/api/v1/backlogs/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(backlogListView(c, backlogs.update(c.req.param('id'), body))); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/backlogs/:id/archive', (c) => {
    try { return c.json(backlogListView(c, backlogs.update(c.req.param('id'), { archived: true }))); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/backlogs/:id/restore', (c) => {
    try { return c.json(backlogListView(c, backlogs.restore(c.req.param('id')))); } catch (error) { return productError(c, error); }
  });
  app.delete('/api/v1/backlogs/:id', (c) => {
    try {
      const authContext = c.get('authContext') ?? null;
      let visiblePrompts = null;
      if (authContext) {
        visiblePrompts = db.prepare(`SELECT COUNT(*) AS n FROM prompt_runs
          WHERE backlog_id = ? AND id IN (SELECT value FROM json_each(?))`)
          .get(c.req.param('id'), JSON.stringify(authzAccessibleIds(authContext, 'prompt', 'read'))).n;
      }
      const result = backlogs.delete(c.req.param('id'));
      // The service reports every prompt it moved; for a session principal
      // report only the rows this principal can read (never another scope's count).
      return c.json(visiblePrompts == null ? result : { ...result, movedPrompts: visiblePrompts });
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/backlog/items', (c) => {
    const projectId = c.req.query('projectId');
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    let items = backlogItemsForRequest(c, {
      backlogId: c.req.query('backlogId') ?? null, projectId: projectId ?? null,
      includeArchived: c.req.query('includeArchived') === '1', limit: Number(c.req.query('limit') ?? 500),
    });
    const q = c.req.query('q');
    if (q) { const needle = String(q).toLowerCase(); items = items.filter((i) => `${i.title} ${i.promptText}`.toLowerCase().includes(needle)); }
    const status = c.req.query('status');
    if (status) items = items.filter((i) => i.status === status);
    const category = c.req.query('category');
    if (category && category !== 'all') items = items.filter((i) => i.ownerCategory === category);
    return c.json({ items, total: items.length, backlogs: backlogListForRequest(c, { includeArchived: c.req.query('includeArchived') === '1' }) });
  });
  app.patch('/api/v1/prompts/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      const result = promptRevisions.edit(c.req.param('id'), {
        projectId: scope.projectId, promptText: body.promptText, title: body.title,
        changedBy: body.changedBy ?? bootstrap.owner.id, conversationId: body.conversationId ?? null,
      });
      if (result.followUp) scheduler.kick();
      return c.json(result, result.followUp ? 201 : 200);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/prompts/:id/revisions', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try { return c.json({ revisions: promptRevisions.revisions(c.req.param('id'), { projectId: scope.projectId }) }); }
    catch (error) { return productError(c, error); }
  });
  app.patch('/api/v1/prompts/:id/backlog', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const prompt = db.prepare('SELECT id, project_id FROM prompt_runs WHERE id = ?').get(c.req.param('id'));
    if (!prompt || prompt.project_id !== scope.projectId) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    try { return c.json(backlogs.movePrompt(prompt.id, body.backlogId)); } catch (error) { return productError(c, error); }
  });
  app.patch('/api/v1/prompts/:id/priority', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    if (!['low','medium','high','critical'].includes(body.priority)) return c.json({ error: 'priority must be low, medium, high or critical' }, 400);
    const row = db.prepare('SELECT id FROM prompt_runs WHERE id = ? AND project_id = ?').get(c.req.param('id'), scope.projectId);
    if (!row) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    db.prepare('UPDATE prompt_runs SET priority = ?, updated_at = ? WHERE id = ?').run(body.priority, new Date().toISOString(), row.id);
    return c.json({ id: row.id, priority: body.priority });
  });
  app.post('/api/v1/prompts/:id/release', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(c.req.param('id'), scope.projectId);
    if (!row) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    if (!['waiting', 'blocked'].includes(row.status) && !(row.status === 'queued' && c.req.query('force') === '1')) {
      return c.json({ error: `prompt in status ${row.status} cannot be released; only backlog-waiting/blocked work can be released` }, 409);
    }
    // V6.5: releasing must not bypass a paused Goal, goal model policy or a
    // pending manual approval. The authoritative scheduler worker re-checks
    // the same guard at claim time as a second line of defence.
    if (queueTombstonePresent(row)) return c.json({ error: 'a tombstoned prompt cannot be released; restore it first', code: 'queue/deleted' }, 409);
    const releaseBlockers = promptHoldBlockers({ ...row, status: 'queued' });
    if (releaseBlockers.length) return c.json({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: releaseBlockers }, 409);
    const at = new Date().toISOString();
    db.prepare("UPDATE prompt_runs SET status = 'queued', error = NULL, updated_at = ? WHERE id = ?").run(at, row.id);
    pushStep(row.id, 'Released', 'backlog entry released to the authoritative scheduler');
    scheduler.kick();
    return c.json({ id: row.id, status: 'queued' });
  });
  app.post('/api/v1/prompts/:id/pause', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const row = db.prepare('SELECT id, status FROM prompt_runs WHERE id = ? AND project_id = ?').get(c.req.param('id'), scope.projectId);
    if (!row) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    if (row.status !== 'queued') return c.json({ error: `pause is currently supported for queued work only (status ${row.status}); running work can be stopped cooperatively` }, 409);
    db.prepare("UPDATE prompt_runs SET status = 'waiting', updated_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
    pushStep(row.id, 'Paused', 'queued prompt paused (held outside scheduler claim)');
    return c.json({ id: row.id, status: 'waiting' });
  });
  app.post('/api/v1/prompts/:id/retry', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(c.req.param('id'), scope.projectId);
    if (!row) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    if (!['failed', 'blocked', 'cancelled', 'waiting'].includes(row.status)) return c.json({ error: `prompt in status ${row.status} cannot be retried` }, 409);
    if (queueTombstonePresent(row)) return c.json({ error: 'a tombstoned prompt cannot be retried; restore it first', code: 'queue/deleted' }, 409);
    const retryBlockers = promptHoldBlockers({ ...row, status: 'queued', cancel_requested: 0 });
    if (retryBlockers.length) return c.json({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: retryBlockers }, 409);
    db.prepare("UPDATE prompt_runs SET status = 'queued', cancel_requested = 0, cancel_reason = NULL, error = NULL, completed_at = NULL, updated_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
    pushStep(row.id, 'Retry', 'owner requested a retry through the authoritative queue');
    scheduler.kick();
    return c.json({ id: row.id, status: 'queued' });
  });

  // =========================================================================
  // V6.5 §4 — first-class prompt Goal HTTP API (owner-scoped, additive).
  //   POST   /api/v1/goals                     create (Draft) from a project or workspace
  //   GET    /api/v1/goals                     list (workspace/project/state filters)
  //   GET    /api/v1/goals/:id                 view (includes weighted progress)
  //   POST   /api/v1/goals/:id/revise          immutable revision + expectedRevision
  //   POST   /api/v1/goals/:id/activate        Draft → Active (preflight)
  //   POST   /api/v1/goals/:id/pause           freeze new dispatch; attached queued prompts wait
  //   POST   /api/v1/goals/:id/resume          preflight; re-queues goal-held prompts
  //   DELETE /api/v1/goals/:id                 soft delete (POST /delete alias)
  //   POST   /api/v1/goals/:id/restore         archived/deleted → paused (never auto-active)
  //   POST   /api/v1/goals/:id/attach          attach promptRunId and/or conversationId
  //   POST   /api/v1/goals/:id/detach          close active attachment(s)
  //   POST   /api/v1/goals/:id/evidence        append evidence (optionally criterion-bound)
  //   POST   /api/v1/goals/:id/verify          record a verified/rejected criterion verdict
  //   GET    /api/v1/goals/:id/progress        progress + proof trail
  //   POST   /api/v1/goals/:id/transition      workflow state move (verifying/waiting/blocked/...)
  //   POST   /api/v1/goals/:id/complete        Verifying → Completed (verified criteria + rationale)
  //   POST   /api/v1/goals/:id/archive         archive (keeps attachments + history; freezes dispatch)
  //   GET    /api/v1/goals/:id/history         immutable revisions + chronological event trail
  //   GET    /api/v1/goals/:id/integrity       revision hash-chain + projection check (read only)
  //   POST   /api/v1/goals/:id/meet-checkpoint mark a checkpoint met (hash-bound)
  //   POST   /api/v1/goals/:id/approve         approve/reject a gated scope for the current revision
  // V6.4 A09: the owner/actor is the verified session principal when auth is
  // configured, else the legacy bootstrap owner. Workspace/project come from
  // validated DB rows (a project fixes its workspace) and the route gate has
  // already authorized the action. Caller-supplied actorId/ownerUserId/tenantId
  // are ignored.
  // =========================================================================
  const goalCreateTarget = (body, actorId = GOAL_ACTOR, authConfigured = false) => {
    const projectId = body.projectId;
    const requestedWorkspaceId = body.workspaceId;
    if (projectId != null && projectId !== '') {
      if (typeof projectId !== 'string' || !projectId.trim()) queueFail(400, 'goals/invalid-input', 'projectId must be a non-empty string');
      const project = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(projectId);
      if (!project) queueFail(404, 'goals/project-not-found', 'project not found');
      if (requestedWorkspaceId != null && requestedWorkspaceId !== '' && requestedWorkspaceId !== project.workspace_id) {
        queueFail(409, 'goals/workspace-project-mismatch', 'workspaceId does not match the workspace of the named project');
      }
      return { projectId: project.id, workspaceId: project.workspace_id };
    }
    if (requestedWorkspaceId == null || typeof requestedWorkspaceId !== 'string' || !requestedWorkspaceId.trim()) {
      queueFail(400, 'goals/workspace-required', 'projectId or workspaceId is required; no workspace is selected automatically');
    }
    let workspaceId = null;
    if (!authConfigured) {
      try { workspaceId = workspaceLifecycle.get({ ownerId: actorId, workspaceId: requestedWorkspaceId }).id; } catch { workspaceId = null; }
    }
    if (!workspaceId) {
      // In auth mode the w67 gate already authorized this workspace id for the
      // session principal (including an explicit share). The row must exist.
      const workspaceRow = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(requestedWorkspaceId);
      workspaceId = workspaceRow?.id ?? null;
    }
    if (!workspaceId) queueFail(404, 'goals/workspace-not-found', 'workspace not found for the bootstrap owner');
    return { projectId: null, workspaceId };
  };
  app.get('/api/v1/goals', (c) => {
    try {
      const flag = (name) => ['1', 'true'].includes(String(c.req.query(name) ?? '').toLowerCase());
      const workspaceId = c.req.query('workspaceId') || undefined;
      const projectId = c.req.query('projectId') || undefined;
      const state = c.req.query('state') || undefined;
      const ownerUserId = c.req.query('ownerUserId') || undefined;
      const listed = goals.list({
        actorId: goalActorFor(c), workspaceId, projectId, state, ownerUserId,
        includeArchived: flag('includeArchived'), includeDeleted: flag('includeDeleted'),
      });
      // V6.4 §5: report only goals the session principal may read; total is the
      // filtered count (never the unfiltered service total).
      const authContext = c.get('authContext') ?? null;
      if (!authContext) return c.json(listed);
      const allowedGoalIds = new Set(authzAccessibleIds(authContext, 'goal', 'read'));
      const items = listed.items.filter((goal) => allowedGoalIds.has(goal.id));
      return c.json({ ...listed, items, total: items.length });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const actorId = goalActorFor(c);
      const target = goalCreateTarget(body, actorId, Boolean(c.get('authContext')));
      const created = goals.create({
        actorId, workspaceId: target.workspaceId, projectId: target.projectId ?? undefined,
        missionId: body.missionId, title: body.title, objective: body.objective,
        acceptanceCriteria: body.acceptanceCriteria, scope: body.scope, exclusions: body.exclusions,
        priority: body.priority, deadlineAt: body.deadlineAt, budget: body.budget,
        modelPolicy: body.modelPolicy, approvalPolicy: body.approvalPolicy, dependencies: body.dependencies,
        checkpoints: body.checkpoints, requiredCredentials: body.requiredCredentials, maxRounds: body.maxRounds,
        changeSummary: body.changeSummary,
      });
      return c.json({ goal: created }, 201);
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.get('/api/v1/goals/:id', (c) => {
    try { return c.json({ goal: goals.get({ goalId: c.req.param('id'), actorId: goalActorFor(c) }) }); }
    catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/revise', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json({ goal: goals.revise({
        goalId: c.req.param('id'), actorId: goalActorFor(c), expectedRevision: body.expectedRevision,
        changes: body.changes ?? {}, summary: body.summary ?? body.changeSummary,
      }) });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/activate', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const goal = goals.activate({ goalId: c.req.param('id'), actorId: goalActorFor(c) });
      const releasedPromptCount = releaseGoalHeldPrompts(goal.id);
      return c.json({ goal, releasedPromptCount });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/pause', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const goal = goals.pause({ goalId: c.req.param('id'), actorId: goalActorFor(c), reason: body.reason ?? null });
      const heldPromptCount = holdQueuedPromptsForGoal(goal.id, 'goal_paused');
      return c.json({ goal, heldPromptCount });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/resume', async (c) => {
    try {
      const goal = goals.resume({ goalId: c.req.param('id'), actorId: goalActorFor(c) });
      const releasedPromptCount = releaseGoalHeldPrompts(goal.id);
      return c.json({ goal, releasedPromptCount });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  const goalDeleteHandler = async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const goal = goals.delete({
        goalId: c.req.param('id'), actorId: goalActorFor(c),
        reason: body.reason ?? c.req.query('reason') ?? null,
        hard: body.hard === true, mode: body.mode,
      });
      return c.json({ goal });
    } catch (error) { return queueErrorResponse(c, error); }
  };
  app.delete('/api/v1/goals/:id', goalDeleteHandler);
  app.post('/api/v1/goals/:id/delete', goalDeleteHandler);
  app.post('/api/v1/goals/:id/restore', async (c) => {
    try { return c.json({ goal: goals.restore({ goalId: c.req.param('id'), actorId: goalActorFor(c) }) }); }
    catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/attach', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const goalId = c.req.param('id');
      const attachment = goals.attach({
        goalId, actorId: goalActorFor(c),
        promptRunId: body.promptRunId ?? null, conversationId: body.conversationId ?? null,
      });
      // A newly attached, already-queued prompt is held immediately when the
      // goal cannot dispatch yet (paused/draft/approval/model policy).
      const heldPromptIds = [];
      const affected = [];
      if (body.promptRunId) affected.push(body.promptRunId);
      else if (body.conversationId) {
        for (const row of db.prepare('SELECT * FROM prompt_runs WHERE conversation_id = ? AND status = ?').all(body.conversationId, 'queued')) affected.push(row.id);
      }
      for (const promptId of new Set(affected)) {
        const run = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
        if (!run || run.status !== 'queued') continue;
        const blockers = promptHoldBlockers(run);
        if (blockers.length && holdQueuedPromptForBlockers(run, blockers)) heldPromptIds.push(run.id);
      }
      return c.json({
        attachment, duplicate: Boolean(attachment.duplicate), heldPromptIds,
        goal: goals.get({ goalId, actorId: goalActorFor(c) }),
      }, attachment.duplicate ? 200 : 201);
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/detach', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const goalId = c.req.param('id');
      const detached = goals.detach({
        goalId, actorId: goalActorFor(c), attachmentId: body.attachmentId ?? null,
        promptRunId: body.promptRunId ?? null, conversationId: body.conversationId ?? null,
        reason: body.reason ?? null,
      });
      // Remove this goal's hold from affected waiting prompts; re-queue those
      // that have no other blocker left.
      const affectedPromptIds = new Set();
      for (const attachment of detached) if (attachment.promptRunId) affectedPromptIds.add(attachment.promptRunId);
      if (body.conversationId) {
        for (const row of db.prepare('SELECT id FROM prompt_runs WHERE conversation_id = ? AND status = ?').all(body.conversationId, 'waiting')) affectedPromptIds.add(row.id);
      }
      let releasedPromptCount = 0;
      for (const promptId of affectedPromptIds) {
        const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
        if (!row || row.status !== 'waiting') continue;
        const meta = promptMeta(row);
        if (!meta.goalHold || !Object.prototype.hasOwnProperty.call(meta.goalHold, goalId)) continue;
        const holds = { ...meta.goalHold }; delete holds[goalId];
        if (Object.keys(holds).length) meta.goalHold = holds; else delete meta.goalHold;
        delete meta.holdReasons;
        const trial = { ...row, status: 'queued', metadata_json: promptMetaJson(meta) };
        const blockers = promptHoldBlockers(trial);
        if (blockers.length) { holdMetadataForBlockers(trial, blockers); continue; }
        const changed = db.prepare(`UPDATE prompt_runs SET status = 'queued', metadata_json = ?, version = COALESCE(version, 1) + 1, updated_at = ?
            WHERE id = ? AND status = 'waiting'`).run(promptMetaJson(meta), queueNowIso(), row.id);
        if (Number(changed.changes ?? 0) === 1) { releasedPromptCount++; pushStep(row.id, 'Goal detached', `goal ${goalId} detached; prompt returned to the queue`); }
      }
      if (releasedPromptCount) scheduler.kick();
      return c.json({ detached, releasedPromptCount, goal: goals.get({ goalId, actorId: goalActorFor(c) }) });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/evidence', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const goalId = c.req.param('id');
      const evidence = goals.addEvidence({
        goalId, actorId: goalActorFor(c), criterionId: body.criterionId ?? null, kind: body.kind,
        title: body.title, locator: body.locator, summary: body.summary, digest: body.digest,
      });
      return c.json({ evidence, goal: goals.get({ goalId, actorId: goalActorFor(c) }) }, 201);
    } catch (error) { return queueErrorResponse(c, error); }
  });
  // Additive helper so the API can reach verified progress (not in the core
  // create/list/get/… list, but required for observable weighted progress).
  app.post('/api/v1/goals/:id/verify', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json({ goal: goals.verifyCriterion({
        goalId: c.req.param('id'), actorId: goalActorFor(c), criterionId: body.criterionId,
        evidenceId: body.evidenceId, verdict: body.verdict ?? 'verified', note: body.note ?? null,
      }) });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.get('/api/v1/goals/:id/progress', (c) => {
    try {
      const goalId = c.req.param('id');
      const view = goals.get({ goalId, actorId: goalActorFor(c) });
      const proof = goals.proof({ goalId, actorId: goalActorFor(c) });
      return c.json({
        goalId: view.id, state: view.state, isDone: view.isDone, progress: view.progress,
        acceptanceCriteria: view.acceptanceCriteria, checkpoints: view.checkpoints,
        roundGuard: view.roundGuard, dispatch: view.dispatch, revision: view.revision, proof,
      });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  // V6.5 Goals lifecycle completeness: expose the remaining GoalService state
  // transitions (only the service decides what is legal — invalid moves surface
  // as 409 goals/invalid-transition with the current state), completion gating
  // (the service refuses with goals/incomplete, goals/checkpoint-unmet,
  // goals/predecessor-incomplete, goals/approval-required, goals/no-criteria),
  // archive/restore, and the read-only revision/event history + integrity check.
  // Like pause/resume, every state that can no longer dispatch immediately moves
  // attached queued prompts to waiting (goalHold), and returning to Active
  // releases the prompts whose hold is now clean again. The service remains the
  // authority: these side effects never bypass its preflight or its audit trail.
  const goalAfterStateChange = (goal) => {
    if (goal.state === 'active') return { releasedPromptCount: releaseGoalHeldPrompts(goal.id) };
    return { heldPromptCount: holdQueuedPromptsForGoal(goal.id, `goal_${goal.state}`) };
  };
  app.post('/api/v1/goals/:id/transition', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const goal = goals.transition({
        goalId: c.req.param('id'), actorId: goalActorFor(c), to: body.to, reason: body.reason ?? null,
      });
      return c.json({ goal, ...goalAfterStateChange(goal) });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/complete', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      // `note` is the owner's explicit completion rationale: GoalService stores
      // it as the state reason and in the append-only completed event. Never
      // force-complete: every unmet criterion/checkpoint/approval/predecessor
      // keeps the goal in Verifying with the service's 409 refusal details.
      const goal = goals.complete({
        goalId: c.req.param('id'), actorId: goalActorFor(c),
        note: body.note ?? body.rationale ?? null,
      });
      return c.json({ goal, ...goalAfterStateChange(goal) });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/archive', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const goal = goals.archive({
        goalId: c.req.param('id'), actorId: goalActorFor(c), reason: body.reason ?? null,
      });
      return c.json({ goal, ...goalAfterStateChange(goal) });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.get('/api/v1/goals/:id/history', (c) => {
    try { return c.json(goals.history({ goalId: c.req.param('id'), actorId: goalActorFor(c) })); }
    catch (error) { return queueErrorResponse(c, error); }
  });
  app.get('/api/v1/goals/:id/integrity', (c) => {
    try { return c.json(goals.verifyIntegrity({ goalId: c.req.param('id'), actorId: goalActorFor(c) })); }
    catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/meet-checkpoint', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const goal = goals.meetCheckpoint({
        goalId: c.req.param('id'), actorId: goalActorFor(c), checkpointId: body.checkpointId,
        evidenceId: body.evidenceId ?? null, note: body.note ?? null,
      });
      return c.json({ goal });
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/approve', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json({ goal: goals.approve({
        goalId: c.req.param('id'), actorId: goalActorFor(c), scope: body.scope,
        decision: body.decision ?? 'approved', note: body.note ?? null,
      }) });
    } catch (error) { return queueErrorResponse(c, error); }
  });

  // =========================================================================
  // V6.6 B1 — persistent schedules HTTP API (owner-scoped, additive).
  //   GET    /api/v1/schedules                  list (?workspaceId&projectId&state&includeDeleted)
  //   POST   /api/v1/schedules                  create (+ optional idempotencyKey)
  //   POST   /api/v1/schedules/preview          stateless next-N occurrence preview
  //   GET    /api/v1/schedules/:id              view (incl. next occurrences + ledger counts)
  //   PATCH  /api/v1/schedules/:id              update (POST …/update alias); expectedRevision
  //   POST   /api/v1/schedules/:id/pause        pause (idempotent; freezes materialization)
  //   POST   /api/v1/schedules/:id/resume       resume (no paused-backlog catch-up)
  //   POST   /api/v1/schedules/:id/skip         skip exactly one occurrenceId (idempotent)
  //   DELETE /api/v1/schedules/:id              soft delete (POST …/delete alias)
  //   GET    /api/v1/schedules/:id/history      append-only events + occurrence/run ledger
  // The actor is always the verified session principal (legacy bootstrap owner
  // when auth is unconfigured); body actorId/ownerUserId/tenantId are ignored.
  // w58 access is authorized in the central route gate (see schedules block
  // above) and re-checked against DB membership by ScheduleService. No route
  // executes a run or writes externally.
  // =========================================================================
  const scheduleActorFor = (c) => c?.get?.('authContext')?.principal?.userId ?? bootstrap.owner.id;
  const scheduleErrorResponse = (c, error) => {
    if (error instanceof ScheduleError || error?.name === 'ScheduleError') {
      return c.json({
        error: error.message, code: error.code ?? 'schedules/error', details: error.details ?? {},
      }, Number.isInteger(error.status) ? error.status : 400);
    }
    return queueErrorResponse(c, error);
  };
  const scheduleObjectBody = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {});
  app.get('/api/v1/schedules', (c) => {
    try {
      const listed = schedules.list({
        actorId: scheduleActorFor(c),
        workspaceId: c.req.query('workspaceId') || undefined,
        projectId: c.req.query('projectId') || undefined,
        state: c.req.query('state') || undefined,
        ownerUserId: c.req.query('ownerUserId') || undefined,
        includeDeleted: ['1', 'true'].includes(String(c.req.query('includeDeleted') ?? '').toLowerCase()),
      });
      return c.json(listed);
    } catch (error) { return scheduleErrorResponse(c, error); }
  });
  app.post('/api/v1/schedules', async (c) => {
    const body = scheduleObjectBody(await c.req.json().catch(() => ({})));
    try {
      const headerKey = c.req.header('idempotency-key');
      const idempotency = body.idempotencyKey === undefined && headerKey ? { idempotencyKey: headerKey } : {};
      const schedule = schedules.create({ ...body, ...idempotency, actorId: scheduleActorFor(c) });
      return c.json({ schedule }, schedule.deduplicated ? 200 : 201);
    } catch (error) { return scheduleErrorResponse(c, error); }
  });
  app.post('/api/v1/schedules/preview', async (c) => {
    const body = scheduleObjectBody(await c.req.json().catch(() => ({})));
    try {
      return c.json({ preview: schedules.preview({ ...body, actorId: scheduleActorFor(c) }) });
    } catch (error) { return scheduleErrorResponse(c, error); }
  });
  app.get('/api/v1/schedules/:id', (c) => {
    try {
      return c.json({ schedule: schedules.get({ scheduleId: c.req.param('id'), actorId: scheduleActorFor(c) }) });
    } catch (error) { return scheduleErrorResponse(c, error); }
  });
  const scheduleUpdateHandler = async (c) => {
    const body = scheduleObjectBody(await c.req.json().catch(() => ({})));
    try {
      const schedule = schedules.update({
        ...body, scheduleId: c.req.param('id'), actorId: scheduleActorFor(c),
      });
      return c.json({ schedule });
    } catch (error) { return scheduleErrorResponse(c, error); }
  };
  app.patch('/api/v1/schedules/:id', scheduleUpdateHandler);
  app.post('/api/v1/schedules/:id/update', scheduleUpdateHandler);
  app.post('/api/v1/schedules/:id/pause', async (c) => {
    const body = scheduleObjectBody(await c.req.json().catch(() => ({})));
    try {
      return c.json({ schedule: schedules.pause({
        ...body, scheduleId: c.req.param('id'), actorId: scheduleActorFor(c),
      }) });
    } catch (error) { return scheduleErrorResponse(c, error); }
  });
  app.post('/api/v1/schedules/:id/resume', async (c) => {
    const body = scheduleObjectBody(await c.req.json().catch(() => ({})));
    try {
      return c.json({ schedule: schedules.resume({
        ...body, scheduleId: c.req.param('id'), actorId: scheduleActorFor(c),
      }) });
    } catch (error) { return scheduleErrorResponse(c, error); }
  });
  app.post('/api/v1/schedules/:id/skip', async (c) => {
    const body = scheduleObjectBody(await c.req.json().catch(() => ({})));
    try {
      return c.json(schedules.skip({
        ...body, scheduleId: c.req.param('id'), actorId: scheduleActorFor(c),
      }));
    } catch (error) { return scheduleErrorResponse(c, error); }
  });
  const scheduleDeleteHandler = async (c) => {
    const body = scheduleObjectBody(await c.req.json().catch(() => ({})));
    try {
      return c.json({
        deleted: true,
        schedule: schedules.delete({ ...body, scheduleId: c.req.param('id'), actorId: scheduleActorFor(c) }),
      });
    } catch (error) { return scheduleErrorResponse(c, error); }
  };
  app.delete('/api/v1/schedules/:id', scheduleDeleteHandler);
  app.post('/api/v1/schedules/:id/delete', scheduleDeleteHandler);
  app.get('/api/v1/schedules/:id/history', (c) => {
    try {
      return c.json(schedules.history({ scheduleId: c.req.param('id'), actorId: scheduleActorFor(c) }));
    } catch (error) { return scheduleErrorResponse(c, error); }
  });

  // =========================================================================
  // V6.5 §3/§4 — inline queue atomic operations (additive).
  //   GET    /api/v1/prompts/:id?projectId=           single decorated run
  //   PATCH  /api/v1/prompts/:id/queue                in-place edit with expectedRevision
  //   DELETE /api/v1/prompts/:id/queue                atomic tombstone (POST …/queue/delete alias)
  //   POST   /api/v1/prompts/:id/queue/restore        short-window Undo (revalidates eligibility/order)
  //   POST   /api/v1/prompts/:id/send-now             real claim ahead of waiting work; onBusy chooses
  //                                                   block | next | parallel | replace
  // All accept commandId (or Idempotency-Key) for retry safety; the record is
  // stored in the existing workforce_settings KV table, never a new migration.
  // =========================================================================
  app.get('/api/v1/prompts/:id', (c) => {
    const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(c.req.param('id'));
    const projectId = c.req.query('projectId') ?? null;
    if (!row || (projectId && row.project_id !== projectId)) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    const meta = promptMeta(row);
    return c.json({
      ...row, steps: JSON.parse(row.steps_json || '[]'),
      attachments: db.prepare('SELECT id, filename, mime, size_bytes, sha256, initiative_id FROM attachments WHERE prompt_run_id = ? AND project_id = ? ORDER BY created_at').all(row.id, row.project_id),
      queuePosition: promptQueuePositions(row.project_id).get(row.id) ?? null,
      ...promptGoalFields(row),
      toolSelection: promptToolSelectionView(row),
      blockedReasons: ['queued', 'waiting'].includes(row.status) && !meta.tombstone ? promptDispatchBlockers(row) : [],
      tombstoned: Boolean(meta.tombstone), tombstone: meta.tombstone ?? null,
    });
  });
  app.patch('/api/v1/prompts/:id/queue', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const promptId = c.req.param('id');
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return c.json({ error: cmd.error }, 400);
    if (body.expectedRevision === undefined || body.expectedRevision === null) {
      return c.json({ error: 'expectedRevision is required for a queue edit', code: 'queue/revision-required' }, 400);
    }
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      return c.json({ error: 'expectedRevision must be a positive integer', code: 'queue/revision-invalid' }, 400);
    }
    const hasText = body.promptText !== undefined;
    const hasTitle = body.title !== undefined;
    if (!hasText && !hasTitle) return c.json({ error: 'promptText or title is required', code: 'queue/no-changes' }, 400);
    if (hasText && (typeof body.promptText !== 'string' || !body.promptText.trim() || body.promptText.length > 20000)) {
      return c.json({ error: 'promptText must be a non-empty string of at most 20000 characters' }, 400);
    }
    if (hasTitle && body.title !== null && (typeof body.title !== 'string' || body.title.length > 240)) {
      return c.json({ error: 'title must be a string of at most 240 characters or null' }, 400);
    }
    const nextTitleInput = hasTitle ? (body.title === null ? null : (String(body.title).trim() || null)) : undefined;
    const fingerprint = queueCommandFingerprint('queue.edit', promptId, scope.projectId, {
      expectedRevision, promptText: hasText ? body.promptText : null, titleProvided: hasTitle, title: hasTitle ? nextTitleInput : null,
    });
    const expectedCommand = { kind: 'queue.edit', promptId, projectId: scope.projectId, fingerprint };
    try {
      const replay = queueCommandReplay(cmd.commandId, expectedCommand);
      if (replay) return queueReplayResponse(c, replay);
      const result = immediateTransaction(() => {
        const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(promptId, scope.projectId);
        if (!row) queueFail(404, 'queue/not-found', 'prompt not found in the explicit project');
        const meta = promptMeta(row);
        if (meta.tombstone) queueFail(409, 'queue/deleted', 'a tombstoned prompt cannot be edited; restore it first');
        if (row.status === 'running' || row.lease_owner) queueFail(409, 'queue/claimed', 'prompt was claimed/running; a running prompt is never mutated', { status: row.status });
        if (!['queued', 'waiting'].includes(row.status)) queueFail(409, 'queue/invalid-state', `prompt in status ${row.status} cannot be edited in the queue`, { status: row.status });
        if (row.cancel_requested) queueFail(409, 'queue/cancelled', 'prompt is flagged for cancellation and cannot be edited');
        const currentRevision = Number(row.version ?? 1);
        if (currentRevision !== expectedRevision) {
          queueFail(409, 'queue/revision-conflict', `prompt changed to revision ${currentRevision}`, { currentRevision, expectedRevision, status: row.status });
        }
        const nextText = hasText ? body.promptText : row.prompt_text;
        const nextTitle = hasTitle ? nextTitleInput : (row.title ?? null);
        const unchanged = nextText === row.prompt_text && nextTitle === (row.title ?? null);
        if (!unchanged) {
          db.prepare('INSERT INTO prompt_revisions (id, prompt_id, version, title, prompt_text, changed_by, created_at) VALUES (?,?,?,?,?,?,?)')
            .run(`prr_${randomUUID().slice(0, 12)}`, row.id, currentRevision, row.title ?? null, row.prompt_text, ownerIdForRequest(c), queueNowIso());
          const changed = db.prepare(`UPDATE prompt_runs SET prompt_text = ?, title = ?, version = COALESCE(version, 1) + 1, updated_at = ?
              WHERE id = ? AND version = ? AND status IN ('queued', 'waiting') AND lease_owner IS NULL AND cancel_requested = 0`)
            .run(nextText, nextTitle, queueNowIso(), row.id, currentRevision);
          if (Number(changed.changes ?? 0) !== 1) queueFail(409, 'queue/revision-conflict', 'prompt changed while it was being edited', { currentRevision });
          pushStep(row.id, 'Queue edit', `edited in place at revision ${currentRevision} → ${currentRevision + 1}`);
        }
        const fresh = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(row.id);
        const out = {
          changed: !unchanged, promptId, version: Number(fresh.version), expectedRevision, status: fresh.status,
          prompt: { id: fresh.id, promptText: fresh.prompt_text, title: fresh.title, status: fresh.status, version: Number(fresh.version), updatedAt: fresh.updated_at },
          queuePosition: promptQueuePositions(scope.projectId).get(promptId) ?? null, counts: queueCounts(scope.projectId),
        };
        if (cmd.commandId) queueCommandWrite(cmd.commandId, { ...expectedCommand, status: 200, result: out, createdAt: queueNowIso() });
        return out;
      });
      return c.json(result, 200);
    } catch (error) { return queueErrorResponse(c, error); }
  });
  const queueDeleteHandler = async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const promptId = c.req.param('id');
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return c.json({ error: cmd.error }, 400);
    if (body.expectedRevision === undefined || body.expectedRevision === null) {
      return c.json({ error: 'expectedRevision is required for a queue delete', code: 'queue/revision-required' }, 400);
    }
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      return c.json({ error: 'expectedRevision must be a positive integer', code: 'queue/revision-invalid' }, 400);
    }
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 500) : (typeof c.req.query('reason') === 'string' ? c.req.query('reason').slice(0, 500) : null);
    const fingerprint = queueCommandFingerprint('queue.delete', promptId, scope.projectId, { expectedRevision, reason });
    const expectedCommand = { kind: 'queue.delete', promptId, projectId: scope.projectId, fingerprint };
    try {
      const replay = queueCommandReplay(cmd.commandId, expectedCommand);
      if (replay) return queueReplayResponse(c, replay);
      const result = immediateTransaction(() => {
        const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(promptId, scope.projectId);
        if (!row) queueFail(404, 'queue/not-found', 'prompt not found in the explicit project');
        const meta = promptMeta(row);
        if (meta.tombstone) queueFail(409, 'queue/deleted', 'prompt is already tombstoned; Undo it to restore');
        if (row.status === 'running' || row.lease_owner) queueFail(409, 'queue/claimed', 'prompt was claimed/running; a running prompt is never mutated', { status: row.status });
        if (!['queued', 'waiting'].includes(row.status)) queueFail(409, 'queue/invalid-state', `prompt in status ${row.status} cannot be deleted from the queue`, { status: row.status });
        if (row.cancel_requested) queueFail(409, 'queue/cancelled', 'prompt is already flagged for cancellation');
        const currentRevision = Number(row.version ?? 1);
        if (currentRevision !== expectedRevision) {
          queueFail(409, 'queue/revision-conflict', `prompt changed to revision ${currentRevision}`, { currentRevision, expectedRevision, status: row.status });
        }
        const at = queueNowIso();
        const tombstone = {
          id: `qt_${randomBytes(9).toString('hex')}`, deletedAt: at, deletedBy: ownerIdForRequest(c),
          priorStatus: row.status, priorPriority: row.priority, priorPosition: row.position,
          priorScheduledFor: row.scheduled_for ?? null, priorVersion: currentRevision,
          // Derive the Undo deadline from the same timestamp as deletedAt so the
          // window is exactly QUEUE_UNDO_WINDOW_MS (a second clock read can tick
          // over by 1 ms and make expiresAt - deletedAt 60001/59999).
          expiresAt: new Date(Date.parse(at) + QUEUE_UNDO_WINDOW_MS).toISOString(), reason,
        };
        meta.tombstone = tombstone;
        const changed = db.prepare(`UPDATE prompt_runs SET status = 'cancelled', cancel_requested = 1, cancel_reason = 'queue_deleted',
            completed_at = ?, updated_at = ?, version = COALESCE(version, 1) + 1, metadata_json = ?
          WHERE id = ? AND version = ? AND status IN ('queued', 'waiting') AND lease_owner IS NULL AND cancel_requested = 0`)
          .run(at, at, promptMetaJson(meta), row.id, currentRevision);
        if (Number(changed.changes ?? 0) !== 1) queueFail(409, 'queue/revision-conflict', 'prompt changed while it was being deleted', { currentRevision });
        pushStep(row.id, 'Removed from queue', `tombstone ${tombstone.id} · undo before ${tombstone.expiresAt}`);
        const fresh = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(row.id);
        const out = {
          deleted: true, promptId, version: Number(fresh.version), expectedRevision,
          tombstone: { id: tombstone.id, expiresAt: tombstone.expiresAt, deletedAt: tombstone.deletedAt, priorStatus: tombstone.priorStatus, priorPriority: tombstone.priorPriority, priorPosition: tombstone.priorPosition },
          undoToken: tombstone.id, undoWindowMs: QUEUE_UNDO_WINDOW_MS,
          counts: queueCounts(scope.projectId), remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
        };
        if (cmd.commandId) queueCommandWrite(cmd.commandId, { ...expectedCommand, status: 200, result: out, createdAt: queueNowIso() });
        return out;
      });
      return c.json(result, 200);
    } catch (error) { return queueErrorResponse(c, error); }
  };
  app.delete('/api/v1/prompts/:id/queue', queueDeleteHandler);
  app.post('/api/v1/prompts/:id/queue/delete', queueDeleteHandler);
  const promoteWaitingPromptToQueued = (row) => {
    if (!row || row.status !== 'waiting') return row;
    const meta = promptMeta(row);
    delete meta.goalHold; delete meta.holdReasons;
    const changed = db.prepare(`UPDATE prompt_runs SET status = 'queued', metadata_json = ?, updated_at = ?
        WHERE id = ? AND status = 'waiting' AND lease_owner IS NULL`).run(promptMetaJson(meta), queueNowIso(), row.id);
    return db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(row.id) ?? row;
  };
  app.post('/api/v1/prompts/:id/queue/restore', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const promptId = c.req.param('id');
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return c.json({ error: cmd.error }, 400);
    const undoToken = body.undoToken ?? body.tombstoneId ?? c.req.query('undoToken') ?? null;
    const fingerprint = queueCommandFingerprint('queue.restore', promptId, scope.projectId, { undoToken: undoToken ?? null });
    const expectedCommand = { kind: 'queue.restore', promptId, projectId: scope.projectId, fingerprint };
    try {
      const replay = queueCommandReplay(cmd.commandId, expectedCommand);
      if (replay) return queueReplayResponse(c, replay);
      const result = immediateTransaction(() => {
        const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(promptId, scope.projectId);
        if (!row) queueFail(404, 'queue/not-found', 'prompt not found in the explicit project');
        let meta = promptMeta(row);
        const tombstone = meta.tombstone;
        if (!tombstone) queueFail(409, 'queue/not-tombstoned', 'prompt has no queue tombstone to restore');
        if (row.status !== 'cancelled' || row.cancel_reason !== 'queue_deleted') queueFail(409, 'queue/undo-invalid', 'prompt changed after it was removed from the queue; Undo is no longer available');
        if (undoToken != null && undoToken !== tombstone.id) queueFail(409, 'queue/undo-token-mismatch', 'undoToken does not match this prompt tombstone');
        const expiresMs = Date.parse(tombstone.expiresAt);
        if (!Number.isFinite(expiresMs) || Date.now() > expiresMs) queueFail(410, 'queue/undo-expired', `the Undo window expired at ${tombstone.expiresAt}`);
        const priorStatus = tombstone.priorStatus === 'waiting' ? 'waiting' : 'queued';
        delete meta.tombstone;
        let blockers = [];
        let restoredStatus = priorStatus;
        if (priorStatus === 'queued') {
          const trial = { ...row, status: 'queued', cancel_requested: 0, metadata_json: promptMetaJson(meta) };
          blockers = promptHoldBlockers(trial);
          if (blockers.length) {
            restoredStatus = 'waiting';
            meta = withHoldMetadata(meta, blockers);
          }
        }
        const at = queueNowIso();
        const changed = db.prepare(`UPDATE prompt_runs SET status = ?, cancel_requested = 0, cancel_reason = NULL, completed_at = NULL,
            lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, metadata_json = ?,
            version = COALESCE(version, 1) + 1, updated_at = ?
          WHERE id = ? AND version = ? AND status = 'cancelled'`)
          .run(restoredStatus, promptMetaJson(meta), at, row.id, Number(row.version ?? 1));
        if (Number(changed.changes ?? 0) !== 1) queueFail(409, 'queue/undo-invalid', 'prompt changed while it was being restored');
        pushStep(row.id, 'Queue delete undone', restoredStatus === 'waiting' ? `restored to waiting (held: ${blockers.map((blocker) => blocker.code).join(', ')})` : 'restored to the scheduler queue');
        const fresh = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(row.id);
        const out = {
          restored: true, promptId, status: restoredStatus, priorStatus, version: Number(fresh.version),
          held: restoredStatus === 'waiting' && priorStatus === 'queued', blockedReasons: blockers,
          queuePosition: promptQueuePositions(scope.projectId).get(promptId) ?? null,
          counts: queueCounts(scope.projectId), remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
        };
        if (cmd.commandId) queueCommandWrite(cmd.commandId, { ...expectedCommand, status: 200, result: out, createdAt: queueNowIso() });
        return out;
      });
      if (result.status === 'queued') scheduler.kick();
      return c.json(result, 200);
    } catch (error) { return queueErrorResponse(c, error); }
  });
  const createAndClaimParallelFork = (source, { commandId = null } = {}) => {
    const sourceContext = parseJsonLoose(source.context_json, null);
    // V6.4 A09: a fork is attributed to the source run's initiating principal,
    // never unconditionally to the instance owner; it must still be able to
    // execute in that project (re-derived from DB, no snapshot).
    const sourceInitiator = typeof sourceContext?.initiatingUserId === 'string' && sourceContext.initiatingUserId
      ? sourceContext.initiatingUserId : GOAL_ACTOR;
    let newContext;
    try {
      // Independent snapshot: new executionId/contextHash and a fresh session;
      // no source worktree is borrowed (the fork never shares mutable state).
      newContext = createExecutionContext(db, {
        projectId: source.project_id, repositoryId: sourceContext?.repositoryId ?? undefined,
        branch: sourceContext?.branch ?? undefined, agentId: sourceContext?.agentId ?? undefined,
        conversationId: source.conversation_id ?? sourceContext?.conversationId ?? undefined,
        permissionProfile: sourceContext?.permissionProfile ?? undefined,
        environment: sourceContext?.environment ?? undefined, executionPolicy: sourceContext?.executionPolicy ?? undefined,
        mode: source.mode, allowRepositoryChoice: true,
      }, {
        ownerId: sourceInitiator,
        initiatorAuthorizer: () => principalExecutionBasis(sourceInitiator, source.project_id, source.mode).allowed === true,
      });
    } catch (error) {
      return { ok: false, code: 'queue/fork-context-failed', error: error?.message ?? 'could not create an independent fork context', reasons: [{ code: 'fork_context_failed', message: error?.message ?? '' }] };
    }
    const forkId = `pr_${randomUUID().slice(0, 8)}`;
    const at = queueNowIso();
    const position = (db.prepare('SELECT COALESCE(MAX(position), 0) p FROM prompt_runs WHERE project_id = ?').get(source.project_id).p ?? 0) + 1;
    const meta = { forkOf: source.id, forkReason: 'send-now parallel', forkedBy: sourceInitiator, createdAt: at };
    if (commandId) meta.forkCommandId = commandId;
    // V6.5 local tools — a parallel fork re-runs the same prompt, so it keeps
    // the source prompt's persisted tool selection instead of silently
    // widening it to legacy/unrestricted.
    const forkSourceMeta = promptMeta(source);
    if (forkSourceMeta.toolSelection !== undefined && forkSourceMeta.toolSelection !== null) meta.toolSelection = forkSourceMeta.toolSelection;
    db.prepare(`INSERT INTO prompt_runs
        (id, project_id, prompt_text, title, priority, position, mode, requested_role, role, context_json, capacity_json,
         conversation_id, backlog_id, parent_prompt_id, scheduled_for, dependencies_json, updated_at, status, metadata_json,
         permission_mode, permission_grant_id, requested_model_id, manual_proposal_id, version)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,'[]',?,'queued',?,?,?,?,?,1)`)
      .run(forkId, source.project_id, source.prompt_text, source.title ?? null, source.priority, position, source.mode,
        source.requested_role ?? null, source.role ?? null, JSON.stringify(newContext), source.capacity_json ?? null,
        source.conversation_id ?? null, source.backlog_id ?? 'bl_general', at, JSON.stringify(meta),
        source.permission_mode ?? 'auto', source.permission_grant_id ?? null, source.requested_model_id ?? null, source.manual_proposal_id ?? null);
    try {
      persistExecutionContext(db, newContext, { promptRunId: forkId });
      for (const attachment of db.prepare('SELECT goal_id FROM goal_attachments WHERE detached_at IS NULL AND prompt_run_id = ? ORDER BY rowid ASC').all(source.id)) {
        try { goals.attach({ goalId: attachment.goal_id, actorId: sourceInitiator, promptRunId: forkId }); }
        catch { /* the same-conversation attachment still governs the fork; never fail the claim for a duplicate attach */ }
      }
      pushStep(forkId, 'Parallel fork', `independent fork of ${source.id}; the original queue item is unchanged`);
    } catch (error) {
      try {
        db.prepare(`UPDATE prompt_runs SET status = 'cancelled', cancel_requested = 1, cancel_reason = 'send_now_fork_failed',
            completed_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'`).run(queueNowIso(), queueNowIso(), forkId);
      } catch { /* best-effort orphan cleanup; never mask the original error */ }
      return { ok: false, code: 'queue/fork-failed', error: error?.message ?? 'parallel fork setup failed', forkPromptId: forkId, reasons: [{ code: 'fork_failed', message: error?.message ?? '' }] };
    }
    const previousPerProject = scheduler.perProjectConcurrency;
    let attempt;
    try {
      scheduler.perProjectConcurrency = previousPerProject + 1;
      attempt = attemptImmediateClaim(db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(forkId));
    } finally { scheduler.perProjectConcurrency = previousPerProject; }
    if (!attempt.claimed) {
      db.prepare(`UPDATE prompt_runs SET status = 'cancelled', cancel_requested = 1, cancel_reason = 'send_now_fork_not_claimed',
          completed_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'`).run(queueNowIso(), queueNowIso(), forkId);
      pushStep(forkId, 'Parallel fork failed', 'the scheduler did not claim the fork; cancelled so it cannot duplicate later');
      return { ok: false, code: 'queue/fork-not-claimed', error: 'the scheduler did not claim the parallel fork', forkPromptId: forkId, reasons: [{ code: 'fork_not_claimed' }] };
    }
    const forkRow = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(forkId);
    return {
      ok: true, forkPromptId: forkId,
      fork: {
        id: forkRow.id, status: forkRow.status, version: forkRow.version, forkOf: source.id,
        parentPromptId: null, contextHash: newContext.contextHash, executionId: newContext.executionId,
        conversationId: forkRow.conversation_id, independentContext: true,
      },
    };
  };
  const sendNextWatchers = new Map();
  const armRunNextWatcher = (promptId, projectId) => {
    if (sendNextWatchers.has(promptId)) return;
    const token = { stopped: false };
    sendNextWatchers.set(promptId, token);
    const stop = () => { token.stopped = true; sendNextWatchers.delete(promptId); };
    (async () => {
      while (!token.stopped) {
        const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
        if (!row) { stop(); return; }
        const meta = promptMeta(row);
        if (!meta.sendNowNext) { stop(); return; }
        if (row.status === 'running' || !['queued', 'waiting'].includes(row.status)) { stop(); return; }
        if (!(scheduler.started && !scheduler.stopping)) { stop(); return; }
        const lane = queueLaneStatus(projectId);
        if (!lane.globalBusy && !lane.projectBusy) {
          const blockers = promptDispatchBlockers(row);
          if (blockers.length) {
            const nextMeta = promptMeta(row); delete nextMeta.sendNowNext;
            db.prepare('UPDATE prompt_runs SET metadata_json = ?, updated_at = ? WHERE id = ?').run(promptMetaJson(nextMeta), queueNowIso(), row.id);
            pushStep(row.id, 'Send now blocked', blockers.map((blocker) => blocker.code).join(', '));
            stop(); return;
          }
          const target = row.status === 'waiting' ? promoteWaitingPromptToQueued(row) : row;
          if (target.status === 'queued') {
            const attempt = attemptImmediateClaim(target);
            if (attempt.claimed) { stop(); return; }
          }
          await queueSleep(20);
          continue;
        }
        // Await the in-process run(s) holding this project's lane; the promise
        // continuation runs as a microtask before the scheduler's kick timer,
        // so the next claim is ours instead of another queued item.
        const entries = lane.projectRunningIds.map((id) => scheduler.active.get(id)?.promise).filter(Boolean);
        await Promise.race([
          ...(entries.length ? [Promise.allSettled(entries)] : []),
          queueSleep(entries.length ? 50 : 25),
        ]);
      }
    })().catch(() => { stop(); });
  };
  // Concurrent onBusy:'replace' requests each call scheduler.cancel(current, …)
  // before awaiting the same acknowledgement, so the last cancel reason text
  // can name a contender that then loses the claim race. Once the winning
  // replacement actually owns the lease, make the cancelled row's audit text
  // name that winner. Only a replace-authored reason is ever rewritten, and a
  // failed attribution never fails the already-successful claim.
  const attributeReplacementWinner = (replacedPromptId, winnerPromptId) => {
    try {
      db.prepare(`UPDATE prompt_runs SET cancel_reason = ?, updated_at = ?
          WHERE id = ? AND status = 'cancelled' AND cancel_requested = 1
            AND cancel_reason LIKE 'replaced by send-now of %'`)
        .run(`replaced by send-now of ${winnerPromptId}`, queueNowIso(), replacedPromptId);
    } catch { /* audit attribution only; the claim already succeeded */ }
  };
  // A freeze committed between the pre-check and the synchronous scheduler
  // tick makes the DB trigger reject the claim. Re-read the freeze state so the
  // caller still gets the precise dispatch_frozen blocker instead of the
  // generic claim-not-acquired error.
  const claimNotAcquiredConflict = (row, { replacedPromptId = null, status = null, error = null } = {}) => {
    const frozen = promptDispatchBlockers(row).filter((blocker) => blocker.code === 'dispatch_frozen');
    const extra = replacedPromptId ? { replacedPromptId } : {};
    if (frozen.length) {
      return { error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: frozen, ...extra };
    }
    return {
      error: error ?? 'the scheduler did not claim the selected prompt',
      code: 'queue/claim-not-acquired',
      ...extra,
      reasons: [{ code: 'claim_not_acquired', message: 'the scheduler did not claim the selected prompt', status }],
    };
  };
  app.post('/api/v1/prompts/:id/send-now', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const promptId = c.req.param('id');
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return c.json({ error: cmd.error }, 400);
    const onBusy = body.onBusy ?? 'block';
    if (!['block', 'next', 'parallel', 'replace'].includes(onBusy)) {
      return c.json({ error: 'onBusy must be block, next, parallel or replace', code: 'queue/invalid-on-busy' }, 400);
    }
    let expectedRevision = null;
    if (body.expectedRevision !== undefined && body.expectedRevision !== null) {
      expectedRevision = Number(body.expectedRevision);
      if (!Number.isInteger(expectedRevision) || expectedRevision < 1) return c.json({ error: 'expectedRevision must be a positive integer' }, 400);
    }
    const fingerprint = queueCommandFingerprint('queue.send-now', promptId, scope.projectId, { onBusy, expectedRevision });
    const expectedCommand = { kind: 'queue.send-now', promptId, projectId: scope.projectId, fingerprint };
    const finish = (status, result) => {
      if (cmd.commandId) queueCommandWrite(cmd.commandId, { ...expectedCommand, status, result, createdAt: queueNowIso() });
      return c.json(result, status);
    };
    try {
      const replay = queueCommandReplay(cmd.commandId, expectedCommand);
      if (replay) return queueReplayResponse(c, replay);
      const readRow = () => db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(promptId, scope.projectId);
      let row = readRow();
      if (!row) return c.json({ error: 'prompt not found in the explicit project' }, 404);
      if (row.status === 'running' || row.lease_owner) {
        return c.json({ error: 'prompt is claimed/running; send-now never mutates a running prompt', code: 'queue/claimed', status: row.status }, 409);
      }
      if (promptMeta(row).tombstone) return c.json({ error: 'prompt was deleted from the queue; Undo it before sending', code: 'queue/deleted' }, 409);
      if (!['queued', 'waiting'].includes(row.status)) {
        return c.json({ error: `prompt in status ${row.status} cannot be sent now`, code: 'queue/invalid-state', status: row.status }, 409);
      }
      if (expectedRevision != null && Number(row.version ?? 1) !== expectedRevision) {
        return c.json({ error: `prompt revision changed to ${Number(row.version ?? 1)}`, code: 'queue/revision-conflict', currentRevision: Number(row.version ?? 1), expectedRevision }, 409);
      }
      if (!(scheduler.started && !scheduler.stopping)) {
        return c.json({ error: 'the durable prompt scheduler is not running; send-now cannot claim work', code: 'queue/scheduler-not-running', reasons: [{ code: 'scheduler_not_running', message: 'the scheduler is stopped' }] }, 409);
      }
      const blockers = promptDispatchBlockers(row);
      if (blockers.length) return c.json({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: blockers }, 409);
      const lane = queueLaneStatus(scope.projectId);
      if (!lane.globalBusy && !lane.projectBusy) {
        const target = row.status === 'waiting' ? promoteWaitingPromptToQueued(row) : row;
        const attempt = attemptImmediateClaim(target);
        if (attempt.claimed) {
          return finish(200, {
            action: 'claimed', sent: true, promptId, status: 'running', leaseOwner: scheduler.ownerId,
            queuePosition: null, counts: queueCounts(scope.projectId),
            remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
          });
        }
        return c.json(claimNotAcquiredConflict(readRow() ?? row, { status: attempt.reason ?? null }), 409);
      }
      if (onBusy === 'block') {
        return c.json({
          error: 'the execution lane is busy', code: 'queue/lane-busy', reasons: laneBusyReasons(lane),
          options: ['next', 'parallel', 'replace'],
          lane: { effectiveConcurrency: lane.effectiveConcurrency, perProjectConcurrency: lane.perProjectConcurrency, globalActive: lane.globalActive, projectRunningIds: lane.projectRunningIds },
        }, 409);
      }
      if (onBusy === 'next') {
        const meta = promptMeta(row);
        meta.sendNowNext = { commandId: cmd.commandId ?? null, at: queueNowIso(), projectId: scope.projectId, waitingFor: lane.projectRunningIds };
        db.prepare('UPDATE prompt_runs SET metadata_json = ?, updated_at = ? WHERE id = ?').run(promptMetaJson(meta), queueNowIso(), row.id);
        pushStep(row.id, 'Send now queued', `will be claimed next when the lane frees${lane.projectRunningIds.length ? ` (waiting for ${lane.projectRunningIds.join(', ')})` : ''}`);
        armRunNextWatcher(promptId, scope.projectId);
        return finish(202, {
          action: 'run_next_pending', accepted: true, promptId, status: row.status,
          queuePosition: promptQueuePositions(scope.projectId).get(promptId) ?? null,
          waitingFor: lane.projectRunningIds, counts: queueCounts(scope.projectId),
        });
      }
      if (onBusy === 'parallel') {
        if (lane.globalBusy) {
          return c.json({ error: 'no global scheduler slot is free for a parallel fork', code: 'queue/lane-busy', reasons: laneBusyReasons(lane), options: ['next', 'replace'] }, 409);
        }
        if (row.permission_mode === 'manual' && ['execute', 'autonomous'].includes(row.mode)) {
          return c.json({ error: 'one-shot manual approval cannot be forked in parallel; use replace or next', code: 'queue/manual-approval-single-use', reasons: [{ code: 'manual_approval_single_use', message: 'manual approval is one-shot and cannot be shared by two runs' }] }, 409);
        }
        const fork = createAndClaimParallelFork(row, { commandId: cmd.commandId });
        if (!fork.ok) return c.json({ error: fork.error, code: fork.code, forkPromptId: fork.forkPromptId, reasons: fork.reasons ?? [] }, 409);
        return finish(200, {
          action: 'parallel_fork', sent: true, promptId, status: 'running',
          forkPromptId: fork.forkPromptId, fork: fork.fork,
          originalPromptId: promptId, originalPromptStatus: readRow()?.status ?? null,
          counts: queueCounts(scope.projectId), remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
        });
      }
      if (onBusy === 'replace') {
        if (!lane.projectRunningIds.length) {
          return c.json({ error: 'no running prompt in this project to replace; the global lane is busy with other projects', code: 'queue/lane-busy', reasons: laneBusyReasons(lane), options: ['next', 'block'] }, 409);
        }
        const currentId = lane.projectRunningIds[0];
        const cancelResult = scheduler.cancel(currentId, `replaced by send-now of ${promptId}`);
        let acknowledged = false;
        if (cancelResult.found && cancelResult.changed !== false) {
          if (!cancelResult.cancelling) acknowledged = true;
          else {
            const entry = scheduler.active.get(currentId);
            if (entry?.promise) {
              acknowledged = await Promise.race([entry.promise.then(() => true, () => true), queueSleep(QUEUE_CANCEL_ACK_TIMEOUT_MS).then(() => false)]);
            } else {
              const deadline = Date.now() + QUEUE_CANCEL_ACK_TIMEOUT_MS;
              while (Date.now() < deadline) {
                const current = db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(currentId);
                if (!current || current.status !== 'running') { acknowledged = true; break; }
                await queueSleep(10);
              }
            }
            if (acknowledged) {
              const afterCancel = db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(currentId);
              acknowledged = !afterCancel || afterCancel.status !== 'running';
            }
          }
        } else if (cancelResult.found) {
          const current = db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(currentId);
          acknowledged = !current || current.status !== 'running';
        }
        if (!acknowledged) {
          return c.json({
            error: 'the current run did not acknowledge cancellation in time; the selected prompt was not sent',
            code: 'queue/cancel-not-acknowledged', currentPromptId: currentId,
            currentStatus: db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(currentId)?.status ?? null,
            timeoutMs: QUEUE_CANCEL_ACK_TIMEOUT_MS,
          }, 409);
        }
        row = readRow();
        if (!row) return c.json({ error: 'prompt not found after cancelling the current run' }, 404);
        if (row.status === 'running') {
          if (row.lease_owner === scheduler.ownerId) {
            attributeReplacementWinner(currentId, promptId);
            return finish(200, {
              action: 'claimed', replacedPromptId: currentId, sent: true, promptId, status: 'running',
              counts: queueCounts(scope.projectId), remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
            });
          }
          return c.json({ error: 'prompt is already running', code: 'queue/claimed' }, 409);
        }
        if (!['queued', 'waiting'].includes(row.status)) {
          return c.json({ error: `prompt in status ${row.status} cannot be sent now`, code: 'queue/invalid-state' }, 409);
        }
        const postCancelBlockers = promptDispatchBlockers(row);
        if (postCancelBlockers.length) return c.json({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: postCancelBlockers, replacedPromptId: currentId }, 409);
        const afterLane = queueLaneStatus(scope.projectId);
        if (afterLane.globalBusy || afterLane.projectBusy) {
          return c.json({ error: 'the lane became busy again before the selected prompt could be claimed', code: 'queue/lane-busy', reasons: [...laneBusyReasons(afterLane), { code: 'cancel_acknowledged', message: `prompt ${currentId} was cancelled` }], replacedPromptId: currentId }, 409);
        }
        const target = row.status === 'waiting' ? promoteWaitingPromptToQueued(row) : row;
        const attempt = attemptImmediateClaim(target);
        if (attempt.claimed) {
          attributeReplacementWinner(currentId, promptId);
          return finish(200, {
            action: 'replaced_and_claimed', replacedPromptId: currentId, sent: true, promptId, status: 'running',
            counts: queueCounts(scope.projectId), remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
          });
        }
        return c.json(claimNotAcquiredConflict(readRow() ?? row, {
          replacedPromptId: currentId,
          status: attempt.reason ?? null,
          error: 'the scheduler did not claim the selected prompt after cancellation',
        }), 409);
      }
      return c.json({ error: 'unsupported onBusy mode', code: 'queue/invalid-on-busy' }, 400);
    } catch (error) { return queueErrorResponse(c, error); }
  });

  app.get('/api/v1/progress', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    try {
      const query = {
        projectId, backlogId: c.req.query('backlogId') ?? null, conversationId: c.req.query('conversationId') ?? null,
        categories: c.req.query('category') ?? c.req.query('categories') ?? null,
        filters: {
          q: c.req.query('q') ?? null, priority: c.req.query('priority') ?? null, agent: c.req.query('agent') ?? null,
          model: c.req.query('model') ?? null, provider: c.req.query('provider') ?? null,
          from: c.req.query('from') ?? null, to: c.req.query('to') ?? null,
        },
      };
      const authContext = c.get('authContext') ?? null;
      let result;
      if (!authContext || projectId) {
        // Explicit projectId already passed the w58 project-read gate; the
        // session-free legacy runtime keeps its original unscoped behaviour.
        result = progress.listProgress(query);
      } else {
        // V6.5 A09 (D2): an unscoped session list unions only the caller's
        // w58-readable projects. Each project's own list runs the same filters
        // (so a foreign backlogId/conversationId cannot leak either) and the
        // merged result is re-sorted by createdAt. The instance owner uses
        // this path too; only the unconfigured legacy runtime stays unfiltered.
        const accessibleProjectIds = authzAccessibleIds(authContext, 'project', 'read');
        result = {
          prompts: [],
          counts: { all: 0, in_progress: 0, done: 0, blocked: 0, pending: 0, action_required: 0, cancelled: 0 },
        };
        for (const accessibleProjectId of accessibleProjectIds) {
          const part = progress.listProgress({ ...query, projectId: accessibleProjectId });
          result.prompts.push(...part.prompts);
          for (const key of Object.keys(result.counts)) result.counts[key] += Number(part.counts?.[key] ?? 0);
        }
        result.prompts.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))
          || String(b.id ?? '').localeCompare(String(a.id ?? '')));
      }
      return c.json({ ...result, categories: STATUS_CATEGORIES });
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/prompts/:id/progress', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    try {
      const prompt = db.prepare('SELECT id, project_id, title, prompt_text FROM prompt_runs WHERE id = ?').get(c.req.param('id'));
      if (!prompt || (projectId && prompt.project_id !== projectId)) return c.json({ error: 'prompt not found in the explicit project' }, 404);
      return c.json({ title: prompt.title?.trim() || prompt.prompt_text.trim().slice(0, 100), promptText: prompt.prompt_text, ...progress.summary(prompt.id, { projectId: prompt.project_id }) });
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/prompts/:id/criteria', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.projectId) return c.json({ error: 'projectId is required' }, 400);
    try { return c.json({ criteria: progress.addCriteria(c.req.param('id'), { projectId: body.projectId, criteria: body.criteria }) }, 201); }
    catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/criteria/:id/verify', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.projectId) return c.json({ error: 'projectId is required' }, 400);
    try { return c.json(progress.verifyCriterion(c.req.param('id'), { projectId: body.projectId, evidence: body.evidence, verifiedBy: body.verifiedBy ?? bootstrap.owner.id })); }
    catch (error) { return productError(c, error); }
  });
  for (const [action, fn] of [
    ['reopen', (id, projectId, body) => progress.reopenCriterion(id, { projectId, reason: body.reason ?? 'reopened by owner' })],
    ['remove', (id, projectId, body) => progress.removeScope(id, { projectId, reason: body.reason ?? 'removed from approved scope' })],
    ['weight', (id, projectId, body) => progress.setCriterionWeight(id, { projectId, weight: body.weight, reason: body.reason ?? 'weight changed by owner' })],
    ['status', (id, projectId, body) => progress.setStatus(id, { projectId, status: body.status, reason: body.reason ?? null })],
  ]) {
    app.post(`/api/v1/criteria/:id/${action}`, async (c) => {
      const body = await c.req.json().catch(() => ({}));
      if (!body.projectId) return c.json({ error: 'projectId is required' }, 400);
      try { return c.json(fn(c.req.param('id'), body.projectId, body)); } catch (error) { return productError(c, error); }
    });
  }
  app.get('/api/v1/prompts/:id/events', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    try {
      const prompt = db.prepare('SELECT id, project_id FROM prompt_runs WHERE id = ?').get(c.req.param('id'));
      if (!prompt || (projectId && prompt.project_id !== projectId)) return c.json({ error: 'prompt not found in the explicit project' }, 404);
      return c.json({ events: progress.events(prompt.id, { projectId: prompt.project_id }) });
    } catch (error) { return productError(c, error); }
  });

  app.get('/api/v1/briefing', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    const period = ['today', 'week', 'all'].includes(c.req.query('period')) ? c.req.query('period') : 'today';
    return c.json(briefings.summary({ projectId, period }));
  });
  app.get('/api/v1/action-items', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({
      items: actionCenter.list({ projectId, status: c.req.query('status') ?? 'open', promptId: c.req.query('promptId') ?? null }),
      counts: actionCenter.counts({ projectId }),
    });
  });
  app.get('/api/v1/action-items/counts', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    return c.json(actionCenter.counts({ projectId }));
  });
  app.get('/api/v1/inbox', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    const status = c.req.query('status') === 'all' ? 'all' : 'open';
    const base = inbox.list({ projectId, status });
    const proposals = status === 'open' ? permissions.listProposals({ projectId, userId: bootstrap.owner.id, state: 'pending' }).map((p) => ({ id: `proposal:${p.id}`, source: 'manual_proposal', refId: p.id, projectId: p.projectId, promptId: p.promptId ?? null, promptTitle: p.payload?.title ?? null, title: `Manual action proposal: ${p.payload?.title || p.payload?.promptText?.slice(0, 80) || p.requestedMode}`, kind: 'manual_proposal', detail: `Approve once for one state-changing ${p.requestedMode} run in project ${p.projectId}. Requested action: ${p.payload?.promptText || ''}`, requestedBy: 'Manual permission policy', createdAt: p.createdAt, status: 'pending', options: ['Approve once', 'Reject'], requiresReauthentication: false, resolvable: true, resolutionEndpoint: `/api/v1/permission-proposals/${p.id}/decide`, expiresAt: p.expiresAt })) : [];
    const items = [...proposals, ...base.items]; const bySource = items.reduce((acc, item) => { acc[item.source] = (acc[item.source] ?? 0) + 1; return acc; }, {}); const byProject = items.reduce((acc, item) => { const key = item.projectId ?? 'unscoped'; acc[key] = (acc[key] ?? 0) + 1; return acc; }, {});
    return c.json({ ...base, items, counts: { open: items.length, actions: bySource.action_item ?? 0, manualProposals: bySource.manual_proposal ?? 0, approvals: bySource.approval ?? 0, bySource, byProject } });
  });
  app.post('/api/v1/action-items', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(actionCenter.create(body), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/action-items/:id/resolve', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const existing = actionCenter.get(c.req.param('id'));
    if (!existing) return c.json({ error: 'action item not found' }, 404);
    if (existing.requiresReauthentication && body.reauthenticated !== true) return c.json({ error: 'reauthentication required for this action', requiresReauthentication: true }, 403);
    try { return c.json(actionCenter.resolve(c.req.param('id'), { status: body.status ?? 'resolved', resolution: body.resolution ?? body.option ?? null, resolvedBy: body.resolvedBy ?? bootstrap.owner.id })); }
    catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/action-items/:id/reopen', (c) => {
    try { return c.json(actionCenter.reopen(c.req.param('id'))); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/remote/revoke-all', (c) => {
    const changed = db.prepare("UPDATE remote_sessions SET revoked_at = ? WHERE revoked_at IS NULL").run(new Date().toISOString()).changes;
    return c.json({ revokedSessions: changed });
  });
  app.post('/api/v1/remote/qr', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 1000) return c.json({ error: 'text must be a non-empty string of at most 1000 characters' }, 400);
    try {
      const svg = await QRCode.toString(body.text, { type: 'svg', margin: 1, width: 220, errorCorrectionLevel: 'M' });
      return c.json({ svg });
    } catch (error) { return c.json({ error: error.message }, 400); }
  });

  // --- V6.5 §5/6 plugin catalog, adapter status and read-only local actions ---
  // Contract (lead-defined, w61 consumes it):
  //   GET  /api/v1/plugins/catalog            -> {version,asOf,count,entries}
  //   GET  /api/v1/plugins/adapters/status    -> {records,tools}
  //   POST /api/v1/plugins/:id/action         -> {ok,result} or {error,code}
  // Every response is no-store. These routes sit behind the same single-owner
  // local trust fence as every other data API (loopback host, origin/cross-site
  // checks, self-asserted identity rejection, optional SHALL_API_TOKEN).
  const pluginJson = (c, payload, status = 200) => {
    c.header('cache-control', 'no-store');
    return c.json(payload, status);
  };
  const pluginJsonError = (c, status, code, error) => pluginJson(c, { error, code }, status);
  const readPluginJsonBody = async (c) => {
    let raw;
    try { raw = await c.req.text(); } catch { return { ok: false }; }
    if (typeof raw !== 'string' || raw.trim() === '') return { ok: true, body: {} };
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
      return { ok: true, body: parsed };
    } catch { return { ok: false }; }
  };

  // Offline catalog: the merged 40 entries only, no live status is invented here.
  // Entries carry their own group/groupLabel hints; no catalog data is filtered.
  app.get('/api/v1/plugins/catalog', (c) => pluginJson(c, {
    version: CATALOG_VERSION,
    asOf: CATALOG_AS_OF,
    count: CATALOG_ENTRIES.length,
    entries: CATALOG_ENTRIES,
  }));

  const pluginLocalEntries = CATALOG_ENTRIES.filter((entry) => PLUGIN_LOCAL_ADAPTER_IDS.has(entry.id));
  let pluginAdapterListCache = null;
  const pluginAdapters = () => {
    if (!pluginAdapterListCache) {
      const base = createCatalogAdapters();
      if (Array.isArray(pluginAdapterOverride)) {
        const overrides = new Map(pluginAdapterOverride
          .filter((adapter) => adapter && typeof adapter.id === 'string')
          .map((adapter) => [adapter.id, adapter]));
        pluginAdapterListCache = base.map((adapter) => overrides.get(adapter.id) ?? adapter);
      } else pluginAdapterListCache = base;
    }
    return pluginAdapterListCache;
  };
  const pluginLocalAdapters = () => pluginAdapters().filter((adapter) => PLUGIN_LOCAL_ADAPTER_IDS.has(adapter.id));
  const pluginLocalAdapter = (id) => pluginLocalAdapters().find((adapter) => adapter.id === id) ?? null;
  // V6.5 local tools — the ONE enabled plugin/tool registry used both by the
  // adapters/status response (what the Tools picker can show) and by the
  // prompt creation / worker claim validation (what a prompt may allow).
  // Only installed + enabled local catalog plugins contribute tools; a
  // disabled or unknown plugin contributes nothing, so arbitrary command names
  // (e.g. "bash" / "run_command") can never pass validation.
  const pluginEnabledToolRegistry = () => {
    const registry = createAdapterRegistry({ adapters: pluginLocalAdapters() });
    for (const entry of pluginLocalEntries) {
      if (plugins.get(entry.id)?.enabled && pluginLocalAdapter(entry.id)) registry.enable(entry.id);
    }
    return registry;
  };
  const enabledPluginTools = () => pluginEnabledToolRegistry().discoverTools({ enabledOnly: true });

  // Local health probes are bounded, run concurrently and are cached briefly.
  // Only the seven local adapters are probed: version/context/loopback reads
  // (git --version, docker info, kubectl client/current-context, node:sqlite
  // import, playwright module resolution, blender --version, loopback Ollama
  // discovery). No SaaS adapter is called and no provider network traffic is
  // generated here.
  const PLUGIN_HEALTH_TIMEOUT_MS = (Number.isFinite(pluginHealthTimeoutMs) && pluginHealthTimeoutMs > 0) ? pluginHealthTimeoutMs : 2500;
  const PLUGIN_HEALTH_CACHE_TTL_MS = (Number.isFinite(pluginHealthCacheTtlMs) && pluginHealthCacheTtlMs >= 0) ? pluginHealthCacheTtlMs : 30_000;
  const runPluginHealthProbe = async (adapter) => {
    const controller = new AbortController();
    let timer = null;
    try {
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => {
          try { controller.abort(); } catch { /* ignore */ }
          resolve({
            ok: false,
            error: {
              code: 'timeout',
              message: `${adapter.name} health check did not answer within ${PLUGIN_HEALTH_TIMEOUT_MS} ms.`,
              remedy: 'Retry later or confirm that the local tool responds.',
              retryable: true,
            },
          });
        }, PLUGIN_HEALTH_TIMEOUT_MS);
        if (typeof timer.unref === 'function') timer.unref();
      });
      const result = await Promise.race([
        Promise.resolve().then(() => adapter.healthCheck({ signal: controller.signal, timeoutMs: PLUGIN_HEALTH_TIMEOUT_MS })),
        timeout,
      ]);
      if (!result || typeof result.ok !== 'boolean') {
        return { ok: false, error: { code: 'adapter_error', message: 'Adapter health check returned an invalid result envelope.', remedy: 'Check the local adapter installation and retry.' } };
      }
      return result;
    } catch {
      return { ok: false, error: { code: 'adapter_error', message: 'Adapter health check failed.', remedy: 'Check the local adapter installation and retry.' } };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const pluginHealthCache = new Map();
  const pluginHealthInFlight = new Map();
  const pluginHealthFor = (adapter) => {
    const cached = pluginHealthCache.get(adapter.id);
    if (cached && PLUGIN_HEALTH_CACHE_TTL_MS > 0 && Date.now() - cached.atMs < PLUGIN_HEALTH_CACHE_TTL_MS) return Promise.resolve(cached);
    if (pluginHealthInFlight.has(adapter.id)) return pluginHealthInFlight.get(adapter.id);
    const pending = (async () => {
      const envelope = await runPluginHealthProbe(adapter);
      const entry = { atMs: Date.now(), envelope };
      if (PLUGIN_HEALTH_CACHE_TTL_MS > 0) pluginHealthCache.set(adapter.id, entry);
      return entry;
    })();
    const tracked = pending.finally(() => { pluginHealthInFlight.delete(adapter.id); });
    pluginHealthInFlight.set(adapter.id, tracked);
    return tracked;
  };

  app.get('/api/v1/plugins/adapters/status', async (c) => {
    try {
      const probed = new Map();
      await Promise.all(pluginLocalEntries.map(async (entry) => {
        const adapter = pluginLocalAdapter(entry.id);
        if (!adapter) return; // absent adapter -> no health claim, record stays honest
        probed.set(entry.id, await pluginHealthFor(adapter));
      }));
      const records = {};
      for (const entry of pluginLocalEntries) {
        const adapter = pluginLocalAdapter(entry.id);
        const pluginRow = plugins.get(entry.id);
        const enabled = Boolean(pluginRow?.enabled);
        const installed = Boolean(pluginRow);
        const actionIds = adapter ? adapter.actions.filter((action) => action.access === 'read').map((action) => action.id) : [];
        const health = probed.get(entry.id);
        const record = {
          enabled,
          installed,
          health: health ? health.envelope : null,
          checkedAt: health ? new Date(health.atMs).toISOString() : null,
          credential: null, // local adapters need no credential
          connectedAs: null,
          limitations: [],
          blockedActionIds: enabled ? [] : actionIds,
          canDisconnect: false,
          lastOperation: null,
        };
        // Use the shared pure UI derivation so `state` agrees exactly with what
        // pluginDiscover.js renders. Health success/failure is never overridden.
        const ui = derivePluginState(entry, record);
        record.state = ui.id;
        record.detail = ui.detail;
        record.remedy = ui.remedy;
        record.source = ui.source;
        record.liveVerified = ui.liveVerified;
        record.asOf = ui.asOf;
        records[entry.id] = record;
      }
      const registry = pluginEnabledToolRegistry();
      return pluginJson(c, { records, tools: registry.discoverTools({ enabledOnly: true }) });
    } catch {
      return pluginJsonError(c, 500, 'plugin_status_failed', 'adapter status could not be collected');
    }
  });

  const pluginEnvPathList = () => {
    const raw = String(process.env.SHALL_PLUGIN_APPROVED_ROOTS ?? '');
    const values = [];
    for (const line of raw.split(/\r?\n/)) {
      for (const part of line.split(delimiter)) {
        const value = part.trim();
        if (value) values.push(value);
      }
    }
    return values;
  };
  const pluginEnvList = (name) => String(process.env[name] ?? '').split(',').map((part) => part.trim()).filter(Boolean);

  app.post('/api/v1/plugins/:id/action', async (c) => {
    const id = c.req.param('id');
    const entry = getCatalogEntry(id);
    if (!entry) return pluginJsonError(c, 404, 'plugin_not_found', 'plugin not found in the catalog');
    if (!PLUGIN_LOCAL_ADAPTER_IDS.has(id)) {
      return pluginJsonError(c, 403, 'adapter_not_local', 'only read-only local adapters can be invoked from this endpoint');
    }
    const parsed = await readPluginJsonBody(c);
    if (!parsed.ok) return pluginJsonError(c, 400, 'invalid_body', 'request body must be a JSON object');
    const { actionId, params } = parsed.body;
    if (typeof actionId !== 'string' || !actionId.trim()) return pluginJsonError(c, 400, 'invalid_action', 'actionId is required');
    if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params))) {
      return pluginJsonError(c, 400, 'invalid_params', 'params must be a JSON object when provided');
    }
    const installedPlugin = plugins.get(id);
    if (!installedPlugin) return pluginJsonError(c, 403, 'plugin_not_installed', 'install the plugin and acknowledge its permissions before invoking it');
    if (!installedPlugin.enabled) return pluginJsonError(c, 403, 'plugin_not_enabled', 'the plugin is not enabled');
    const adapter = pluginLocalAdapter(id);
    if (!adapter) return pluginJsonError(c, 404, 'adapter_not_found', 'no local adapter is registered for this plugin');
    const action = adapter.actions.find((candidate) => candidate.id === actionId);
    if (!action) return pluginJsonError(c, 404, 'action_not_found', 'the adapter does not support this action');
    if (action.access !== 'read') return pluginJsonError(c, 403, 'action_not_read_only', 'only read-only actions can be invoked');

    const projectId = 'catalog';
    const serviceGate = pluginServiceGate(plugins, { permission: 'project:read', defaultProjectId: projectId });
    const permissionCheck = async (input) => {
      await serviceGate(input);
      const scope = input?.ctx?.projectId ?? input?.params?.projectId ?? projectId;
      // Every local adapter manifest declares files:project-read; Ollama also
      // declares loopback network. Require the installed manifest to hold the
      // declared capabilities and to declare the exact tool being invoked.
      plugins.assertPermission(id, 'files:project-read', { projectId: scope });
      if (id === 'ollama') plugins.assertPermission(id, 'network:loopback', { projectId: scope });
      const expectedTool = `${id}_${actionId}`.replace(/[^a-z0-9_-]+/g, '_').toLowerCase().slice(0, 64);
      const declared = Array.isArray(installedPlugin.manifest?.tools) ? installedPlugin.manifest.tools : [];
      if (!declared.some((tool) => tool && tool.name === expectedTool)) {
        throw new Error('the installed plugin manifest does not declare this tool');
      }
      return true;
    };
    try {
      const registry = createAdapterRegistry({ adapters: [adapter], permissionCheck });
      registry.enable(id);
      // Approvals are server-side configuration, never request-body input.
      const ctx = {
        projectId,
        timeoutMs: 10_000,
        approvedRoots: pluginEnvPathList(),
        approvedContexts: pluginEnvList('SHALL_PLUGIN_APPROVED_CONTEXTS'),
        approvedOrigins: pluginEnvList('SHALL_PLUGIN_APPROVED_ORIGINS'),
      };
      const result = await registry.invoke(id, actionId, params ?? {}, ctx);
      if (!result || result.ok !== true) {
        const failure = result && typeof result.error === 'object' && result.error ? result.error : {};
        return pluginJson(c, {
          ok: false,
          error: typeof failure.message === 'string' && failure.message ? failure.message : 'adapter action failed',
          code: typeof failure.code === 'string' ? failure.code : 'adapter_error',
          result,
        });
      }
      return pluginJson(c, { ok: true, result });
    } catch {
      return pluginJsonError(c, 500, 'plugin_action_failed', 'adapter action could not be completed');
    }
  });

  // --- V6.5 §6 plugin connection lifecycle + Keychain-backed credential vault --
  // Contract (host-owned; the pure lifecycle is
  // packages/shall-plugins/src/connection-lifecycle.js, the vault contract is
  // secure-store-contract.js and the macOS Keychain backend is
  // scripts/macos-keychain-vault.mjs):
  //   GET  /api/v1/plugins/connections?workspaceId=&providerId=&includeDisconnected=1
  //   GET  /api/v1/plugins/connections/status?workspaceId=
  //   POST /api/v1/plugins/connections/:provider/begin
  //   GET  /api/v1/plugins/connections/:provider/callback?code=&state=
  //   POST /api/v1/plugins/connections/:connectionId/disconnect
  //   POST /api/v1/plugins/connections/:connectionId/default
  // Scope always comes from the server: the signed-in principal's legacy
  // user id (`ownerIdForRequest`) plus an explicit, validated workspaceId
  // (default: the owner's default active workspace). Request input can never
  // name another user. In auth-gated mode the w67 gate admits ANY signed-in
  // account, but only through w58 workspace access: list/status need workspace
  // `read` for an explicit workspaceId; begin/disconnect/default need workspace
  // `write`; a callback needs workspace `write` for the state-indexed attempt
  // and that attempt's userKey must equal the session principal's userId.
  // An omitted workspaceId keeps the handler's existing default (the caller's
  // own default active workspace). The instance owner is never a wildcard —
  // its userKey is its own principal userId only. Signed-out is 401 and a
  // locked session is 423 on every route. One narrow exception: the GET
  // callback may instead present its begin-issued, state-bound HttpOnly
  // SameSite=Lax binding cookie (Path /api/v1/plugins/connections) because a
  // provider's top-level redirect does not carry the SameSite=Strict session
  // cookie; that admission re-checks the originating live session, its
  // account/user match and the w58 workspace `write` access. The lifecycle
  // still verifies state, provider, window, active user, identity and scopes.
  // In legacy mode all paths are scoped to the bootstrap owner as before.
  // SAFE METADATA (public records/defaults/redacted audit) and a HASH-ONLY
  // pending-attempt index are hydrated at boot from a 0600 JSON file under the
  // profile data dir and written after every mutating connection route (the
  // `:memory:` DB with no explicit dataDir keeps process-memory only).
  // Credential bundles go only to the injected vault — never to a record,
  // audit entry, log, persisted file or response. State/nonce/PKCE verifier,
  // authorization codes and cookies are never persisted.
  // No route ever returns an access token (there is no token-export route).

  const pluginConnectionErrorStatus = Object.freeze({
    configuration_required: 409,
    invalid_request: 400,
    unknown_provider: 404,
    missing_state: 400,
    state_mismatch: 400,
    attempt_expired: 410,
    attempt_replayed: 409,
    provider_mismatch: 409,
    callback_mismatch: 400,
    return_target_mismatch: 403,
    user_switched: 409,
    authorization_denied: 403,
    authorization_failed: 502,
    identity_unverified: 422,
    scopes_unverified: 422,
    no_useful_capability: 422,
    credential_missing: 409,
    storage_failed: 503,
    not_found: 404,
    not_connected: 409,
    reconnect_required: 409,
    credential_expired: 409,
    refresh_failed: 502,
    operation_failed: 500,
  });
  const pluginConnectionFailure = (code, message, extra = {}) => ({
    ok: false,
    code,
    error: { code, message, remedy: null, retryable: false, details: null },
    ...extra,
  });
  const pluginConnectionKeychainChannel = resolveKeychainChannel({
    option: keychainChannel,
    env: process.env,
    dataDir: runtimeDataDir,
  });
  const pluginConnectionVaultFactoryResolved = typeof pluginConnectionVaultFactory === 'function'
    ? pluginConnectionVaultFactory
    : ({ userKey, providerId }) => (
      process.platform === 'darwin'
        ? createMacosKeychainVault({ userKey, providerId, channel: pluginConnectionKeychainChannel })
        : createCredentialVault({ store: createMemoryCredentialStore() })
    );
  const pluginConnectionVaultSummary = () => (typeof pluginConnectionVaultFactory === 'function'
    ? { backend: 'injected', persistent: null }
    : (process.platform === 'darwin'
      ? { backend: 'macos-keychain', persistent: true }
      : { backend: 'memory-reference', persistent: false }));
  // V6.5 provider persistence: connection records, defaults, the redacted audit
  // and a HASH-ONLY pending-attempt index survive restarts in a 0600 JSON file
  // under the profile data dir. Never credentials: those live only in the
  // injected vault (macOS Keychain by default) under the stable conn_… id.
  // A `:memory:` DB with no explicit dataDir is the throw-away unit-test
  // shape, so it keeps the previous process-memory behaviour. Passing an
  // explicit dataDir or pluginConnectionMetadataFile enables the file store.
  const pluginConnectionMetadataFileResolved = typeof pluginConnectionMetadataFile === 'string' && pluginConnectionMetadataFile.trim()
    ? resolve(pluginConnectionMetadataFile)
    : null;
  const pluginConnectionMetadataEnabled = pluginConnectionMetadataFileResolved !== null
    || !(dbPath === ':memory:' && dataDir === undefined);
  const pluginConnectionMetadataPath = pluginConnectionMetadataEnabled
    ? (pluginConnectionMetadataFileResolved ?? join(effectiveDataDir, CONNECTION_STORE_FILENAME))
    : null;
  let pluginConnectionMetadataStore = null;
  if (pluginConnectionMetadataPath) {
    try { pluginConnectionMetadataStore = createConnectionMetadataStore({ filePath: pluginConnectionMetadataPath }); }
    catch { pluginConnectionMetadataStore = null; }
  }
  const pluginConnectionStoreHealth = { loaded: false, degraded: false, code: null };
  const pluginConnectionPersistence = () => {
    const credentials = typeof pluginConnectionVaultFactory === 'function'
      ? 'injected-vault'
      : (process.platform === 'darwin' ? 'macos-keychain' : 'memory-reference');
    if (!pluginConnectionMetadataStore) {
      return { metadata: 'process-memory', pendingAttempts: 'process-memory', credentials };
    }
    return {
      metadata: 'json-file',
      pendingAttempts: 'json-file-hash-index',
      credentials,
      store: {
        format: CONNECTION_STORE_FORMAT,
        version: CONNECTION_STORE_VERSION,
        loaded: pluginConnectionStoreHealth.loaded,
        degraded: pluginConnectionStoreHealth.degraded,
      },
    };
  };

  // Public PKCE flow configuration. The 8 merged placeholders stay
  // unconfigured (clientId/redirectUri blank) unless SHALL_PLUGIN_CONNECTION_FLOWS
  // supplies ONLY those two public fields as JSON:
  //   {"github":{"clientId":"<public>","redirectUri":"http://127.0.0.1:<port>/api/v1/plugins/connections/github/callback"}}
  // Any other field (a client secret) is refused by configureProviderFlow;
  // invalid entries are ignored and the provider stays unconfigured/fail-closed.
  const pluginConnectionFlows = new Map();
  for (const [providerId, flow] of Object.entries(PROVIDER_FLOW_CONFIGS)) pluginConnectionFlows.set(providerId, flow);
  let pluginConnectionEnvFlows = {};
  try {
    const parsed = JSON.parse(String(process.env.SHALL_PLUGIN_CONNECTION_FLOWS ?? '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) pluginConnectionEnvFlows = parsed;
  } catch { /* malformed config leaves every provider unconfigured */ }
  for (const [providerId, patch] of Object.entries(pluginConnectionEnvFlows)) {
    const base = pluginConnectionFlows.get(providerId);
    if (!base || !patch || typeof patch !== 'object' || Array.isArray(patch)) continue;
    // Only the two public fields are accepted; a secret-like extra field makes
    // the whole entry invalid (the provider stays unconfigured, fail closed).
    if (Object.keys(patch).some((key) => key !== 'clientId' && key !== 'redirectUri')) continue;
    if (typeof patch.clientId !== 'string' || typeof patch.redirectUri !== 'string') continue;
    try { pluginConnectionFlows.set(providerId, configureProviderFlow(base, { clientId: patch.clientId, redirectUri: patch.redirectUri })); }
    catch { /* invalid public configuration stays unconfigured */ }
  }
  for (const candidate of (Array.isArray(pluginConnectionFlowDefinitions) ? pluginConnectionFlowDefinitions : [])) {
    try {
      const flow = defineProviderFlow(candidate);
      pluginConnectionFlows.set(flow.providerId, flow);
    } catch { /* an invalid injected flow is ignored, never partially trusted */ }
  }

  // Test-only loopback provider mode: a synthetic OAuth provider the test
  // suite starts on 127.0.0.1. Enabled only with BOTH env flags +
  // non-production + isolated data + an injected descriptor whose authorize,
  // token and userinfo endpoints are loopback http and whose redirectUri is
  // exactly this runtime's callback route. Outside that gate the descriptor
  // is ignored (no flow, no verifier, no network).
  const pluginConnectionTestProviderValid = Boolean(
    pluginConnectionTestProvider && typeof pluginConnectionTestProvider === 'object' && !Array.isArray(pluginConnectionTestProvider)
    && typeof pluginConnectionTestProvider.providerId === 'string'
    && /^[a-z0-9][a-z0-9-]{1,62}$/.test(pluginConnectionTestProvider.providerId)
    && typeof pluginConnectionTestProvider.clientId === 'string' && pluginConnectionTestProvider.clientId.trim() !== ''
    && authLoopbackHttpUrl(pluginConnectionTestProvider.authorizationEndpoint)
    && authLoopbackHttpUrl(pluginConnectionTestProvider.tokenEndpoint)
    && authLoopbackHttpUrl(pluginConnectionTestProvider.userinfoEndpoint)
    && authLoopbackHttpUrl(pluginConnectionTestProvider.redirectUri)
    && (() => {
      try {
        return new URL(pluginConnectionTestProvider.redirectUri).pathname
          === `/api/v1/plugins/connections/${pluginConnectionTestProvider.providerId}/callback`;
      } catch { return false; }
    })(),
  );
  const pluginConnectionTestMode = Boolean(
    pluginConnectionTestProviderValid
    && process.env[PLUGIN_CONNECTION_TEST_PROVIDER_ENV] === '1'
    && process.env[PLUGIN_CONNECTION_TEST_DATA_ENV] === '1'
    && authNonProduction && authIsolatedData,
  );
  let pluginConnectionTestVerifier = null;
  if (pluginConnectionTestMode) {
    const provider = pluginConnectionTestProvider;
    const requestedScopes = Array.isArray(provider.scopes) && provider.scopes.length > 0 ? provider.scopes : ['account.read'];
    try {
      const testFlow = defineProviderFlow({
        providerId: provider.providerId,
        displayName: typeof provider.displayName === 'string' && provider.displayName.trim() ? provider.displayName : 'Loopback test provider',
        authorizationEndpoint: provider.authorizationEndpoint,
        tokenEndpoint: provider.tokenEndpoint,
        clientId: provider.clientId,
        redirectUri: provider.redirectUri,
        scopes: { requested: requestedScopes, required: requestedScopes },
        capabilities: Array.isArray(provider.capabilities) && provider.capabilities.length > 0
          ? provider.capabilities
          : [{ id: 'account.read', title: 'Read the connected test account', requiresScopes: [requestedScopes[0]] }],
      });
      pluginConnectionFlows.set(testFlow.providerId, testFlow);
      pluginConnectionTestVerifier = async (input) => {
        const fetchJson = async (url, init) => {
          const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
          if (!response.ok) {
            const error = new Error('the loopback test provider request failed');
            error.code = 'loopback_exchange_failed';
            throw error;
          }
          return response.json();
        };
        const token = await fetchJson(provider.tokenEndpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
          body: new URLSearchParams({
            grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri,
            client_id: testFlow.clientId, code_verifier: input.codeVerifier,
          }),
        });
        if (!token || typeof token.access_token !== 'string' || !token.access_token) {
          const error = new Error('the loopback test provider returned no access token');
          error.code = 'loopback_exchange_failed';
          throw error;
        }
        const profile = await fetchJson(provider.userinfoEndpoint, {
          headers: { authorization: `Bearer ${token.access_token}`, accept: 'application/json' },
        });
        const grantedScopes = typeof token.scope === 'string' ? token.scope.split(/\s+/).filter(Boolean) : [];
        const expiresIn = Number(token.expires_in);
        return {
          identity: {
            subject: typeof profile?.sub === 'string' ? profile.sub : '',
            ...(typeof profile?.preferred_username === 'string' ? { username: profile.preferred_username } : {}),
            ...(typeof profile?.email === 'string' ? { email: profile.email } : {}),
            ...(typeof profile?.name === 'string' ? { displayName: profile.name } : {}),
          },
          grantedScopes,
          credentials: {
            accessToken: token.access_token,
            ...(typeof token.refresh_token === 'string' && token.refresh_token ? { refreshToken: token.refresh_token } : {}),
            ...(typeof token.token_type === 'string' ? { tokenType: token.token_type } : {}),
          },
          ...(Number.isFinite(expiresIn) && expiresIn > 0 ? { expiresIn } : {}),
        };
      };
    } catch { /* invalid test-only flow: leave the gate inert */ }
  }

  // No default verifier: a callback alone can never connect an account. Until
  // the host injects pluginConnectionVerify (or the gated loopback test mode
  // supplies its exchange), every callback fails closed.
  const pluginConnectionFailClosedVerify = async () => {
    const error = new Error('No provider verification hook is configured for plugin connections.');
    error.code = 'verifier_not_configured';
    throw error;
  };
  const pluginConnectionVerifyHook = (typeof pluginConnectionVerify === 'function'
    || (pluginConnectionVerify && typeof pluginConnectionVerify === 'object' && !Array.isArray(pluginConnectionVerify)))
    ? pluginConnectionVerify
    : (pluginConnectionTestVerifier ?? pluginConnectionFailClosedVerify);
  const pluginConnectionRefreshHook = (typeof pluginConnectionRefresh === 'function'
    || (pluginConnectionRefresh && typeof pluginConnectionRefresh === 'object' && !Array.isArray(pluginConnectionRefresh)))
    ? pluginConnectionRefresh
    : null;
  const pluginConnectionNowResolved = typeof pluginConnectionNow === 'function' ? pluginConnectionNow : (() => Date.now());

  // One lifecycle per (user, workspace, provider) scope: the merged lifecycle
  // accepts a single vault while the Keychain vault is scoped per
  // (userKey, providerId). Records/defaults/attempts of one lifecycle are
  // isolated by construction and never cross the scope.
  const pluginConnectionRegistry = new Map();
  const pluginConnectionKey = (userKey, workspaceId, providerId) => JSON.stringify([userKey, workspaceId, providerId]);
  const pluginConnectionEntry = ({ userKey, workspaceId, providerId }) => {
    const flow = pluginConnectionFlows.get(providerId);
    if (!flow) return null;
    const key = pluginConnectionKey(userKey, workspaceId, providerId);
    let entry = pluginConnectionRegistry.get(key);
    if (entry) return entry;
    const vault = pluginConnectionVaultFactoryResolved({
      userKey,
      workspaceId,
      providerId,
      channel: pluginConnectionKeychainChannel,
    });
    const options = {
      flows: [flow],
      vault,
      now: pluginConnectionNowResolved,
      verifyAuthorization: pluginConnectionVerifyHook,
      ...(pluginConnectionRefreshHook ? { refreshCredential: pluginConnectionRefreshHook } : {}),
    };
    if (Number.isInteger(pluginConnectionAttemptTtlMs) && pluginConnectionAttemptTtlMs >= 10_000 && pluginConnectionAttemptTtlMs <= 1_800_000) options.attemptTtlMs = pluginConnectionAttemptTtlMs;
    if (Number.isInteger(pluginConnectionRefreshSkewMs) && pluginConnectionRefreshSkewMs >= 0 && pluginConnectionRefreshSkewMs <= 600_000) options.refreshSkewMs = pluginConnectionRefreshSkewMs;
    if (Number.isInteger(pluginConnectionAuditLimit) && pluginConnectionAuditLimit >= 10 && pluginConnectionAuditLimit <= 5000) options.auditLimit = pluginConnectionAuditLimit;
    const lifecycle = createConnectionLifecycle(options);
    entry = { userKey, workspaceId, providerId, lifecycle };
    pluginConnectionRegistry.set(key, entry);
    return entry;
  };
  // state → { entry, windowId, expiresAtMs }. Needed because a provider
  // callback carries no window id: the attempt-bound window/scope is looked
  // up from the unguessable single-use state the lifecycle issued at begin.
  // Entries outlive a consumed attempt so a replay still reports
  // attempt_replayed (not state_mismatch) until the lifecycle prunes it.
  // Keyed by SHA-256(state) — never by the raw state value — so the same index
  // can be exported to the 0600 metadata file without persisting the state.
  const pluginConnectionAttempts = new Map();
  const pluginConnectionStateHash = (value) => createHash('sha256').update(String(value)).digest('hex');
  const pluginConnectionNowMs = () => {
    const value = pluginConnectionNowResolved();
    if (value instanceof Date) return value.getTime();
    const ms = typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(ms) ? ms : Date.now();
  };
  const pluginConnectionPruneAttempts = () => {
    const now = pluginConnectionNowMs();
    let removed = 0;
    for (const [stateHash, indexed] of pluginConnectionAttempts) {
      // Mirrors ATTEMPT_RETENTION_MS (1 h) in connection-lifecycle.js: keep the
      // index until the lifecycle itself has pruned the consumed attempt.
      if (indexed.expiresAtMs + 60 * 60 * 1000 < now) {
        pluginConnectionAttempts.delete(stateHash);
        removed += 1;
      }
    }
    // Cleanup is durable: the next read no longer sees the expired attempt.
    if (removed > 0 && pluginConnectionMetadataStore) pluginConnectionPersist();
    return removed;
  };
  // The browser binding is a random 32-byte value set as an HttpOnly,
  // SameSite=Lax cookie at begin. Only its SHA-256 hash is kept, bound to the
  // state-indexed attempt; no raw cookie/state value is ever logged or
  // rendered. Comparison is constant-time over the fixed-length digest.
  const pluginConnectionBindingDigest = (value) => createHash('sha256').update(String(value)).digest();
  const pluginConnectionBindingMatches = (indexed, cookieValue) => {
    if (!indexed || !Buffer.isBuffer(indexed.bindingHash)
      || typeof cookieValue !== 'string' || !cookieValue) return false;
    const supplied = pluginConnectionBindingDigest(cookieValue);
    return supplied.length === indexed.bindingHash.length && timingSafeEqual(supplied, indexed.bindingHash);
  };
  // V6.5 persistence hardening: a binding-cookie admission is bound to the
  // session + account that STARTED the attempt, re-checked live at admission.
  // A logged-out / locked session (revoked_at is set by both), an expired
  // session, a re-authenticated (replaced) session, a disabled account, or a
  // session for a different account can no longer complete an in-flight
  // attempt through the Lax cookie alone. The normal Strict-session path keeps
  // its existing 423 locked / 403 non-owner behaviour.
  const pluginConnectionOriginSessionValid = (indexed) => {
    if (!authRouteGateEnabled) return true; // legacy runtime: no session exists
    if (!indexed || typeof indexed.sessionId !== 'string' || !indexed.sessionId) return false;
    if (typeof indexed.accountId !== 'string' || !indexed.accountId) return false;
    try {
      const row = db.prepare('SELECT * FROM shall_account_sessions WHERE id = ?').get(indexed.sessionId);
      if (!row || row.revoked_at) return false;
      if (row.account_id !== indexed.accountId) return false;
      const nowMs = authNowMs();
      if (nowMs >= Date.parse(row.absolute_expires_at) || nowMs >= Date.parse(row.idle_expires_at)) return false;
      const account = db.prepare(`SELECT a.status AS account_status, a.user_id AS user_id, u.status AS user_status
        FROM shall_accounts a JOIN users u ON u.id = a.user_id WHERE a.id = ?`).get(row.account_id);
      if (!account || account.account_status !== 'active' || account.user_status !== 'active') return false;
      if (account.user_id !== indexed.entry.userKey) return false;
      // V6.5 A06 D3: the originating account must STILL hold w58 workspace
      // `write` for the attempt's workspace (a revoked share or membership
      // change cancels an in-flight binding-cookie callback before verification).
      // The context is server-derived from the stored session id + DB principal;
      // the authorization core re-validates the session row itself.
      const principal = accountMigration.principalForAccount(row.account_id);
      const decision = principalAuthz.check(
        { kind: 'session', principal, session: { id: indexed.sessionId } },
        { type: 'workspace', id: indexed.entry.workspaceId, action: 'write' },
      );
      if (decision.allowed !== true) return false;
      return true;
    } catch { return false; }
  };
  // Auth-gate predicate for the one provider-callback GET route. It never
  // replaces the lifecycle's own state/provider/window/user/identity/scope
  // checks: it only proves this browser started the attempt identified by the
  // (still single-use, TTL-checked) state AND that the originating session /
  // account is still live (not revoked, locked, timed out or switched).
  // Every other route, and any state without a matching cookie, remains 401
  // while signed out.
  const pluginConnectionCallbackBindingAdmission = (c) => {
    if (c.req.method.toUpperCase() !== 'GET') return null;
    if (!/^\/api\/v1\/plugins\/connections\/[^/]+\/callback$/.test(c.req.path)) return null;
    const state = c.req.query('state');
    if (typeof state !== 'string' || !state) return null;
    pluginConnectionPruneAttempts();
    const indexed = pluginConnectionAttempts.get(pluginConnectionStateHash(state)) ?? null;
    if (!indexed) return null;
    if (!pluginConnectionBindingMatches(indexed, getCookie(c, PLUGIN_CONNECTION_BINDING_COOKIE))) return null;
    return pluginConnectionOriginSessionValid(indexed) ? indexed : null;
  };
  const pluginConnectionBindingCookieSecure = (c, providerId) => {
    if (authCookieSecure) return true;
    try { if (new URL(c.req.url).protocol === 'https:') return true; } catch { /* ignore */ }
    try {
      if (new URL(pluginConnectionFlows.get(providerId)?.redirectUri ?? '').protocol === 'https:') return true;
    } catch { /* ignore */ }
    return false;
  };
  const pluginConnectionClearBindingCookie = (c, providerId) => setCookie(c, PLUGIN_CONNECTION_BINDING_COOKIE, '', {
    path: PLUGIN_CONNECTION_BINDING_PATH, httpOnly: true, sameSite: 'Lax',
    secure: pluginConnectionBindingCookieSecure(c, providerId), maxAge: 0,
  });
  // Outcomes that consumed/terminated the lifecycle attempt clear THIS
  // attempt's binding cookie (only when the presented cookie still matches its
  // hash). Failures that leave the attempt pending (provider_mismatch,
  // callback_mismatch, return_target_mismatch, ...) keep it for the legitimate
  // callback; a state that is unknown at the gate never clears anything.
  const pluginConnectionAttemptConsumedCodes = new Set([
    'attempt_replayed', 'attempt_expired', 'user_switched', 'authorization_denied', 'authorization_failed',
    'identity_unverified', 'scopes_unverified', 'no_useful_capability', 'credential_missing', 'storage_failed',
    'operation_failed',
  ]);

  // --- V6.5 provider persistence: safe metadata file hydrate / save ---------
  // Scopes whose lifecycle entry could not be created at boot (for example a
  // vault factory that threw) are kept verbatim in the next saved document so
  // a transient failure never silently discards their metadata.
  const pluginConnectionUnrestoredScopes = [];
  const pluginConnectionBuildMetadataDocument = () => {
    const now = pluginConnectionNowMs();
    const scopes = [];
    const includedScopes = new Set();
    for (const entry of pluginConnectionRegistry.values()) {
      try {
        includedScopes.add(pluginConnectionKey(entry.userKey, entry.workspaceId, entry.providerId));
        scopes.push({
          userKey: entry.userKey, workspaceId: entry.workspaceId, providerId: entry.providerId,
          state: entry.lifecycle.exportState(),
        });
      } catch { /* one unreadable lifecycle must not block persisting the rest */ }
    }
    for (const preserved of pluginConnectionUnrestoredScopes) {
      const key = pluginConnectionKey(preserved.userKey, preserved.workspaceId, preserved.providerId);
      if (!includedScopes.has(key)) scopes.push(preserved);
    }
    const attempts = [];
    for (const [stateHash, indexed] of pluginConnectionAttempts) {
      if (!indexed || !indexed.entry) continue;
      if (!(indexed.expiresAtMs + 60 * 60 * 1000 >= now)) continue;
      attempts.push({
        attemptId: indexed.attemptId,
        stateHash,
        providerId: indexed.entry.providerId,
        userKey: indexed.entry.userKey,
        workspaceId: indexed.entry.workspaceId,
        windowId: indexed.windowId,
        route: indexed.returnTarget?.route ?? '/',
        createdAt: new Date(indexed.createdAtMs ?? indexed.expiresAtMs).toISOString(),
        expiresAt: new Date(indexed.expiresAtMs).toISOString(),
        bindingHash: Buffer.from(indexed.bindingHash).toString('hex'),
        sessionId: indexed.sessionId ?? null,
        accountId: indexed.accountId ?? null,
      });
    }
    return {
      format: CONNECTION_STORE_FORMAT,
      version: CONNECTION_STORE_VERSION,
      updatedAt: new Date(now).toISOString(),
      scopes,
      attempts,
    };
  };
  let pluginConnectionPersisting = false;
  const pluginConnectionPersist = () => {
    if (!pluginConnectionMetadataStore || pluginConnectionPersisting) return false;
    pluginConnectionPersisting = true;
    try {
      pluginConnectionMetadataStore.save(pluginConnectionBuildMetadataDocument());
      pluginConnectionStoreHealth.degraded = false;
      pluginConnectionStoreHealth.code = null;
      return true;
    } catch {
      pluginConnectionStoreHealth.degraded = true;
      pluginConnectionStoreHealth.code = 'store_write_failed';
      return false;
    } finally {
      pluginConnectionPersisting = false;
    }
  };
  const pluginConnectionFilterStateToScope = (state, { userKey, workspaceId, providerId }) => ({
    ...state,
    connections: Array.isArray(state.connections)
      ? state.connections.filter((record) => record && typeof record === 'object'
        && record.providerId === providerId && record.scope
        && record.scope.userKey === userKey && record.scope.workspaceId === workspaceId)
      : [],
    defaults: Array.isArray(state.defaults)
      ? state.defaults.filter((row) => row && typeof row === 'object'
        && row.providerId === providerId && row.userKey === userKey && row.workspaceId === workspaceId)
      : [],
    attempts: Array.isArray(state.attempts)
      ? state.attempts.filter((row) => row && typeof row === 'object'
        && row.providerId === providerId && row.userKey === userKey && row.workspaceId === workspaceId)
      : [],
  });
  const pluginConnectionHydrateFromStore = () => {
    if (!pluginConnectionMetadataStore) return;
    const loaded = pluginConnectionMetadataStore.load();
    pluginConnectionStoreHealth.loaded = loaded.ok === true;
    if (!loaded.ok) {
      // Fail safe: corrupt / unreadable / symlinked / oversized store → start
      // with no persisted metadata and report the degradation. Never partially
      // trust a damaged file.
      pluginConnectionStoreHealth.degraded = true;
      pluginConnectionStoreHealth.code = loaded.code ?? 'store_unreadable';
      return;
    }
    const now = pluginConnectionNowMs();
    const hydratedHashes = new Map();
    for (const scopeEntry of loaded.state.scopes) {
      if (!pluginConnectionFlows.has(scopeEntry.providerId)) continue;
      let entry;
      try {
        entry = pluginConnectionEntry({
          userKey: scopeEntry.userKey, workspaceId: scopeEntry.workspaceId, providerId: scopeEntry.providerId,
        });
      } catch {
        pluginConnectionUnrestoredScopes.push(scopeEntry);
        continue;
      }
      if (!entry) continue;
      let result;
      try {
        result = entry.lifecycle.hydrateState(pluginConnectionFilterStateToScope(scopeEntry.state, scopeEntry));
      } catch { continue; }
      if (!result.ok) continue;
      hydratedHashes.set(
        pluginConnectionKey(scopeEntry.userKey, scopeEntry.workspaceId, scopeEntry.providerId),
        new Set(result.attemptStateHashes ?? []),
      );
      // A restored record claims Connected/Limited: verify its vault bundle on
      // the first connections read (never during this synchronous boot).
      if (result.restored.connections > 0) entry.needsVaultReconcile = true;
    }
    for (const raw of loaded.state.attempts) {
      const key = pluginConnectionKey(raw.userKey, raw.workspaceId, raw.providerId);
      const entry = pluginConnectionRegistry.get(key);
      const hashes = hydratedHashes.get(key);
      if (!entry || !hashes || !hashes.has(raw.stateHash)) continue;
      if (pluginConnectionAttempts.has(raw.stateHash)) continue;
      const expiresAtMs = Date.parse(raw.expiresAt);
      const createdAtMs = Date.parse(raw.createdAt);
      if (!Number.isFinite(expiresAtMs) || !Number.isFinite(createdAtMs)) continue;
      if (expiresAtMs + 60 * 60 * 1000 < now) continue;
      pluginConnectionAttempts.set(raw.stateHash, {
        entry,
        attemptId: raw.attemptId,
        windowId: raw.windowId,
        returnTarget: { windowId: raw.windowId, route: raw.route },
        expiresAtMs,
        createdAtMs,
        bindingHash: Buffer.from(raw.bindingHash, 'hex'),
        sessionId: raw.sessionId ?? null,
        accountId: raw.accountId ?? null,
      });
    }
  };
  let pluginConnectionVaultReconcilePromise = null;
  const pluginConnectionReconcileHydratedVaults = async () => {
    if (!pluginConnectionVaultReconcilePromise) {
      pluginConnectionVaultReconcilePromise = (async () => {
        let missing = 0;
        for (const entry of pluginConnectionRegistry.values()) {
          if (!entry.needsVaultReconcile) continue;
          entry.needsVaultReconcile = false;
          try {
            const summary = await entry.lifecycle.reconcileWithVault();
            missing += summary.missing ?? 0;
          } catch { /* a failed probe leaves the record as persisted */ }
        }
        if (missing > 0) pluginConnectionPersist();
      })();
    }
    await pluginConnectionVaultReconcilePromise;
  };
  pluginConnectionHydrateFromStore();

  // Server-derived connection scope: session/legacy owner id + validated
  // explicit workspaceId (default: the owner's default active workspace).
  const pluginConnectionScope = (c, rawWorkspaceId) => {
    const userKey = ownerIdForRequest(c);
    if (rawWorkspaceId !== undefined && rawWorkspaceId !== null && rawWorkspaceId !== '') {
      if (typeof rawWorkspaceId !== 'string') {
        return { ok: false, status: 400, code: 'invalid_request', message: 'workspaceId must be a string when provided' };
      }
      const workspaceId = resolveOwnerWorkspaceId(rawWorkspaceId, userKey);
      if (!workspaceId) return { ok: false, status: 404, code: 'workspace_not_found', message: 'workspace not found in the owner tenant' };
      return { ok: true, scope: { userKey, workspaceId } };
    }
    let rows = [];
    try { rows = workspaceLifecycle.list({ ownerId: userKey }); } catch { rows = []; }
    const workspace = rows.find((row) => row.isDefault === true) ?? rows[0] ?? null;
    if (!workspace) return { ok: false, status: 409, code: 'workspace_unavailable', message: 'no active workspace is available for this owner' };
    return { ok: true, scope: { userKey, workspaceId: workspace.id } };
  };
  const pluginConnectionFind = (connectionId, scope) => {
    for (const entry of pluginConnectionRegistry.values()) {
      if (entry.userKey !== scope.userKey || entry.workspaceId !== scope.workspaceId) continue;
      const record = entry.lifecycle.getConnection({ connectionId, ...scope });
      if (record) return { entry, record };
    }
    return null;
  };
  const pluginConnectionProviderStatus = (scope) => {
    const summaries = [];
    for (const flow of pluginConnectionFlows.values()) {
      const entry = pluginConnectionRegistry.get(pluginConnectionKey(scope.userKey, scope.workspaceId, flow.providerId)) ?? null;
      let all = [];
      let defaultConnectionId = null;
      if (entry) {
        all = entry.lifecycle.listConnections({ ...scope, providerId: flow.providerId, includeDisconnected: true });
        defaultConnectionId = entry.lifecycle.getDefaultConnection({ ...scope, providerId: flow.providerId })?.id ?? null;
      }
      const active = all.filter((record) => record.status !== CONNECTION_STATUS.DISCONNECTED);
      const statuses = active.map((record) => record.status);
      let status = 'Not connected';
      if (statuses.includes(CONNECTION_STATUS.CONNECTED)) status = CONNECTION_STATUS.CONNECTED;
      else if (statuses.includes(CONNECTION_STATUS.LIMITED)) status = CONNECTION_STATUS.LIMITED;
      else if (statuses.includes(CONNECTION_STATUS.RECONNECT_REQUIRED)) status = CONNECTION_STATUS.RECONNECT_REQUIRED;
      else if (all.length > 0) status = CONNECTION_STATUS.DISCONNECTED;
      summaries.push({
        providerId: flow.providerId,
        providerName: flow.displayName,
        configured: flow.configured === true,
        requestedScopes: [...flow.scopes.requested],
        capabilities: flow.capabilities.map((capability) => ({ id: capability.id, title: capability.title })),
        status,
        connected: active.length > 0,
        activeConnectionCount: active.length,
        connectionCount: all.length,
        connectedCount: statuses.filter((s) => s === CONNECTION_STATUS.CONNECTED).length,
        limitedCount: statuses.filter((s) => s === CONNECTION_STATUS.LIMITED).length,
        reconnectRequiredCount: statuses.filter((s) => s === CONNECTION_STATUS.RECONNECT_REQUIRED).length,
        defaultConnectionId,
      });
    }
    return summaries;
  };
  const pluginConnectionOutcomeError = (c, outcome) => {
    const code = outcome?.error?.code ?? 'operation_failed';
    return pluginJson(c, {
      ok: false,
      code,
      error: outcome?.error ?? { code, message: 'The connection operation failed.', remedy: null, retryable: false, details: null },
      ...(outcome?.providerId ? { providerId: outcome.providerId } : {}),
      ...(outcome?.returnTarget ? { returnTarget: outcome.returnTarget } : {}),
    }, pluginConnectionErrorStatus[code] ?? 500);
  };
  const pluginConnectionEscape = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
  // The callback HTML's return link carries the allow-listed failure outcome
  // as pluginConnectionCode=<code> (never state/code/token). The v3 client reads
  // only a known code and strips it from the URL after finalize; without it a
  // denied attempt had no way back to a denied banner (the callback response is
  // served with Referrer-Policy: no-referrer, so document.referrer is empty).
  const pluginConnectionHtmlReturnRoute = (route, outcome) => {
    const safe = typeof route === 'string' && route.startsWith('/') && !route.startsWith('//') && !route.includes('\\') ? route : '/';
    if (!outcome || outcome.ok === true) return safe;
    const code = outcome?.error?.code ?? 'operation_failed';
    if (typeof code !== 'string' || !Object.prototype.hasOwnProperty.call(pluginConnectionErrorStatus, code)) return safe;
    try {
      const url = new URL(safe, 'http://shall.invalid');
      url.searchParams.set('pluginConnectionCode', code);
      return `${url.pathname}${url.search}${url.hash}`;
    } catch { return safe; }
  };
  const pluginConnectionReply = (c, outcome, wantsHtml) => {
    if (!wantsHtml) return outcome.ok ? pluginJson(c, outcome) : pluginConnectionOutcomeError(c, outcome);
    const route = outcome?.returnTarget?.route;
    const safeRoute = pluginConnectionHtmlReturnRoute(route, outcome);
    const code = outcome.ok ? null : (outcome?.error?.code ?? 'operation_failed');
    const httpStatus = outcome.ok ? 200 : (pluginConnectionErrorStatus[code] ?? 500);
    const title = outcome.ok ? 'Account connected' : 'Connection not completed';
    const message = outcome.ok
      ? `${outcome.status} — connected as ${outcome.connection?.account?.displayName || outcome.connection?.account?.username || outcome.connection?.account?.subject || 'the account'}.`
      : (outcome?.error?.message ?? 'The connection operation failed.');
    const detail = outcome.ok ? 'You can close this tab and return to the app.' : `Error code: ${code}`;
    c.header('cache-control', 'no-store');
    c.header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
    return c.html(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${pluginConnectionEscape(title)} — Shall Control Center</title>
<style>body{font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;padding:40px 16px;background:#f6f6f4;color:#1c1c1a}main{max-width:560px;margin:0 auto;background:#fff;border:1px solid #ddd;border-radius:14px;padding:28px}h1{font-size:20px;margin:0 0 12px}a{color:#0a5bd3}</style>
</head><body><main><h1>${pluginConnectionEscape(title)}</h1><p>${pluginConnectionEscape(message)}</p><p>${pluginConnectionEscape(detail)}</p>
<p><a href="${pluginConnectionEscape(safeRoute)}">Return to Shall Control Center</a></p></main></body></html>`, httpStatus);
  };

  app.get('/api/v1/plugins/connections', async (c) => {
    try {
      await pluginConnectionReconcileHydratedVaults();
      const resolved = pluginConnectionScope(c, c.req.query('workspaceId'));
      if (!resolved.ok) return pluginJsonError(c, resolved.status, resolved.code, resolved.message);
      const scope = resolved.scope;
      const providerFilter = c.req.query('providerId');
      if (providerFilter !== undefined && !pluginConnectionFlows.has(providerFilter)) {
        return pluginJsonError(c, 404, 'unknown_provider', 'no provider flow is registered for this provider');
      }
      const includeDisconnected = ['1', 'true'].includes(String(c.req.query('includeDisconnected') ?? '').toLowerCase());
      const connections = [];
      for (const entry of pluginConnectionRegistry.values()) {
        if (entry.userKey !== scope.userKey || entry.workspaceId !== scope.workspaceId) continue;
        if (providerFilter !== undefined && entry.providerId !== providerFilter) continue;
        connections.push(...entry.lifecycle.listConnections({ ...scope, providerId: entry.providerId, includeDisconnected }));
      }
      connections.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      return pluginJson(c, {
        ok: true,
        scope,
        connections,
        providers: pluginConnectionProviderStatus(scope),
        vault: pluginConnectionVaultSummary(),
        persistence: pluginConnectionPersistence(),
      });
    } catch {
      return pluginJsonError(c, 500, 'connection_list_failed', 'plugin connections could not be listed');
    }
  });

  app.get('/api/v1/plugins/connections/status', async (c) => {
    try {
      await pluginConnectionReconcileHydratedVaults();
      const resolved = pluginConnectionScope(c, c.req.query('workspaceId'));
      if (!resolved.ok) return pluginJsonError(c, resolved.status, resolved.code, resolved.message);
      return pluginJson(c, {
        ok: true,
        scope: resolved.scope,
        providers: pluginConnectionProviderStatus(resolved.scope),
        vault: pluginConnectionVaultSummary(),
        persistence: pluginConnectionPersistence(),
      });
    } catch {
      return pluginJsonError(c, 500, 'connection_status_failed', 'plugin connection status could not be read');
    }
  });

  app.post('/api/v1/plugins/connections/:provider/begin', async (c) => {
    const providerId = c.req.param('provider');
    try {
      if (!pluginConnectionFlows.has(providerId)) {
        return pluginJsonError(c, 404, 'unknown_provider', 'no provider flow is registered for this provider');
      }
      const parsed = await readPluginJsonBody(c);
      if (!parsed.ok) return pluginJsonError(c, 400, 'invalid_body', 'request body must be a JSON object');
      const body = parsed.body;
      const resolved = pluginConnectionScope(c, body.workspaceId);
      if (!resolved.ok) return pluginJsonError(c, resolved.status, resolved.code, resolved.message);
      const entry = pluginConnectionEntry({ ...resolved.scope, providerId });
      if (!entry) return pluginJsonError(c, 404, 'unknown_provider', 'no provider flow is registered for this provider');
      const outcome = await entry.lifecycle.beginAuthorization({
        providerId,
        ...resolved.scope,
        returnTarget: body.returnTarget,
        ...(body.scopes === undefined ? {} : { scopes: body.scopes }),
      });
      if (!outcome.ok) return pluginConnectionOutcomeError(c, outcome);
      // Remember which attempt (state) belongs to which scope + originating
      // window so the callback route can pass the same windowId back. The
      // state is never logged or echoed in any error; it is already part of
      // the authorizationUrl the caller must open in the system browser.
      pluginConnectionPruneAttempts();
      let bindingValue = null;
      let bindingExpiresAtMs = null;
      try {
        const state = new URL(outcome.authorizationUrl).searchParams.get('state');
        const expiresAtMs = Date.parse(outcome.expiresAt);
        if (state && Number.isFinite(expiresAtMs)) {
          bindingValue = randomBytes(32).toString('base64url');
          const authContext = c.get('authContext') ?? null;
          pluginConnectionAttempts.set(pluginConnectionStateHash(state), {
            entry,
            attemptId: outcome.attemptId,
            windowId: outcome.returnTarget.windowId,
            returnTarget: outcome.returnTarget,
            expiresAtMs,
            createdAtMs: pluginConnectionNowMs(),
            bindingHash: pluginConnectionBindingDigest(bindingValue),
            // The session/account that STARTED the attempt, re-checked at
            // binding-cookie admission so a lock/logout revokes it.
            sessionId: authContext?.session?.id ?? null,
            accountId: authContext?.principal?.accountId ?? null,
          });
          bindingExpiresAtMs = expiresAtMs;
        }
      } catch { /* index is best-effort; the lifecycle remains the state authority */ }
      if (bindingValue) {
        // Narrow Path: the binding is only sent to the connections API, never
        // to other APIs or static assets. Max-Age mirrors the attempt TTL.
        setCookie(c, PLUGIN_CONNECTION_BINDING_COOKIE, bindingValue, {
          path: PLUGIN_CONNECTION_BINDING_PATH, httpOnly: true, sameSite: 'Lax',
          secure: pluginConnectionBindingCookieSecure(c, providerId),
          maxAge: Math.max(1, Math.ceil((bindingExpiresAtMs - pluginConnectionNowMs()) / 1000)),
        });
      }
      pluginConnectionPersist();
      return pluginJson(c, outcome);
    } catch {
      return pluginJsonError(c, 500, 'connection_begin_failed', 'the plugin connection could not be started');
    }
  });

  app.get('/api/v1/plugins/connections/:provider/callback', async (c) => {
    const providerId = c.req.param('provider');
    const wantsHtml = (c.req.header('accept') ?? '').includes('text/html');
    try {
      pluginConnectionPruneAttempts();
      const state = c.req.query('state');
      const indexed = typeof state === 'string' && state
        ? pluginConnectionAttempts.get(pluginConnectionStateHash(state)) ?? null
        : null;
      let entry = indexed?.entry ?? null;
      let windowId = indexed?.windowId ?? '';
      if (!entry) {
        if (!pluginConnectionFlows.has(providerId)) {
          return pluginConnectionReply(c, pluginConnectionFailure('unknown_provider', 'no provider flow is registered for this provider'), wantsHtml);
        }
        const resolved = pluginConnectionScope(c, undefined);
        if (!resolved.ok) {
          return pluginConnectionReply(c, pluginConnectionFailure('invalid_request', resolved.message), wantsHtml);
        }
        entry = pluginConnectionEntry({ ...resolved.scope, providerId });
        windowId = '';
      }
      if (!entry) {
        return pluginConnectionReply(c, pluginConnectionFailure('unknown_provider', 'no provider flow is registered for this provider'), wantsHtml);
      }
      // The active user is always the signed-in principal's legacy user id
      // (bootstrap owner in legacy mode) — never a query/body field. When the
      // gate admitted this callback only via the state-bound binding cookie
      // (no Strict session was sent on the top-level redirect), the active
      // user is the authenticated user that began the attempt.
      const activeUserKey = c.get('authContext')
        ? ownerIdForRequest(c)
        : (indexed?.entry?.userKey ?? ownerIdForRequest(c));
      let outcome = await entry.lifecycle.completeAuthorization({
        callback: c.req.url,
        windowId,
        activeUserKey,
        providerId,
      });
      // The lifecycle attaches providerId/returnTarget only to some failures;
      // once the attempt is identified from the single-use state, surface the
      // same safe context on every failure so the UI can return to its route.
      if (!outcome.ok && indexed) {
        outcome = {
          ...outcome,
          providerId: outcome.providerId ?? entry.providerId,
          returnTarget: outcome.returnTarget ?? indexed.returnTarget,
        };
      }
      const bindingCookie = getCookie(c, PLUGIN_CONNECTION_BINDING_COOKIE);
      const attemptConsumed = outcome.ok || pluginConnectionAttemptConsumedCodes.has(outcome?.error?.code ?? '');
      if (indexed && attemptConsumed && pluginConnectionBindingMatches(indexed, bindingCookie)) {
        pluginConnectionClearBindingCookie(c, providerId);
      }
      if (indexed || outcome.ok) pluginConnectionPersist();
      return pluginConnectionReply(c, outcome, wantsHtml);
    } catch {
      return pluginConnectionReply(c, pluginConnectionFailure('operation_failed', 'the plugin connection callback could not be completed'), wantsHtml);
    }
  });

  app.post('/api/v1/plugins/connections/:connectionId/disconnect', async (c) => {
    const connectionId = c.req.param('connectionId');
    try {
      const parsed = await readPluginJsonBody(c);
      if (!parsed.ok) return pluginJsonError(c, 400, 'invalid_body', 'request body must be a JSON object');
      const resolved = pluginConnectionScope(c, parsed.body.workspaceId);
      if (!resolved.ok) return pluginJsonError(c, resolved.status, resolved.code, resolved.message);
      const found = pluginConnectionFind(connectionId, resolved.scope);
      if (!found) {
        return pluginConnectionOutcomeError(c, pluginConnectionFailure('not_found',
          'No connection was found in this user/workspace scope.'));
      }
      const outcome = await found.entry.lifecycle.disconnectConnection({ connectionId, ...resolved.scope });
      if (!outcome.ok) return pluginConnectionOutcomeError(c, outcome);
      pluginConnectionPersist();
      return pluginJson(c, outcome);
    } catch {
      return pluginJsonError(c, 500, 'connection_disconnect_failed', 'the plugin connection could not be disconnected');
    }
  });

  app.post('/api/v1/plugins/connections/:connectionId/default', async (c) => {
    const connectionId = c.req.param('connectionId');
    try {
      const parsed = await readPluginJsonBody(c);
      if (!parsed.ok) return pluginJsonError(c, 400, 'invalid_body', 'request body must be a JSON object');
      const resolved = pluginConnectionScope(c, parsed.body.workspaceId);
      if (!resolved.ok) return pluginJsonError(c, resolved.status, resolved.code, resolved.message);
      const found = pluginConnectionFind(connectionId, resolved.scope);
      if (!found) {
        return pluginConnectionOutcomeError(c, pluginConnectionFailure('not_found',
          'No connection was found in this user/workspace scope.'));
      }
      const outcome = await found.entry.lifecycle.setDefaultConnection({ connectionId, ...resolved.scope });
      if (!outcome.ok) return pluginConnectionOutcomeError(c, outcome);
      pluginConnectionPersist();
      return pluginJson(c, outcome);
    } catch {
      return pluginJsonError(c, 500, 'connection_default_failed', 'the default plugin connection could not be changed');
    }
  });

  // --- V6.4 §8 safe local updates API (wraps scripts/shall-updates.mjs) -------
  // The managed install root comes only from SHALL_UPDATE_ROOT. `check` accepts
  // a local candidate source only from SHALL_UPDATE_SOURCE_DIR (optionally a
  // subdirectory inside it); there is no URL/download, no auto-install and no
  // network path. The active-task count is a real prompt_runs probe.
  const updateRoot = () => {
    const value = process.env.SHALL_UPDATE_ROOT;
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  };
  const activePromptTaskCount = () => {
    try {
      const row = db.prepare("SELECT COUNT(*) AS count FROM prompt_runs WHERE status IN ('running','queued','waiting')").get();
      const count = Number(row?.count);
      return Number.isInteger(count) && count >= 0 ? count : null;
    } catch { return null; }
  };
  const updateSourceSelection = (requested) => {
    const configured = process.env.SHALL_UPDATE_SOURCE_DIR;
    if (typeof configured !== 'string' || !configured.trim()) {
      return { ok: false, status: 503, code: 'update_source_not_configured', error: 'no local update source is configured; set SHALL_UPDATE_SOURCE_DIR and retry' };
    }
    let configuredReal;
    try {
      configuredReal = realpathSync(configured.trim());
      if (!statSync(configuredReal).isDirectory()) throw new Error('not a directory');
    } catch {
      return { ok: false, status: 503, code: 'update_source_invalid', error: 'the configured SHALL_UPDATE_SOURCE_DIR is not a readable directory' };
    }
    let selected = configuredReal;
    if (requested !== undefined && requested !== null && requested !== '') {
      if (typeof requested !== 'string' || requested.length > 4096 || requested.includes('\0')) {
        return { ok: false, status: 400, code: 'invalid_source', error: 'sourceDir must be a local path string' };
      }
      const candidate = isAbsolute(requested) ? resolve(requested) : resolve(configuredReal, requested);
      try { selected = realpathSync(candidate); }
      catch { return { ok: false, status: 400, code: 'source_not_found', error: 'the requested local source directory does not exist' }; }
      if (!(selected === configuredReal || selected.startsWith(configuredReal + sep))) {
        return { ok: false, status: 400, code: 'update_source_not_allowed', error: 'sourceDir must stay inside the configured SHALL_UPDATE_SOURCE_DIR' };
      }
      try { if (!statSync(selected).isDirectory()) throw new Error('not a directory'); }
      catch { return { ok: false, status: 400, code: 'invalid_source', error: 'sourceDir must be a directory' }; }
    }
    return { ok: true, source: selected };
  };
  const updateNoStoreError = (c, code, error, status = 500) => pluginJsonError(c, status, code, error);

  app.get('/api/v1/updates/status', (c) => {
    const root = updateRoot();
    if (!root) return updateNoStoreError(c, 'update_root_not_configured', 'no managed update install root is configured; set SHALL_UPDATE_ROOT and retry', 503);
    try {
      const status = getUpdateStatus({ root });
      // Immediate app-bundle honesty: reuse the engine's own managed-install
      // safety decision (read-only, no lock/recovery/write) so the UI shows the
      // disabled statement on Settings open, before any preview. Plain content
      // roots keep the exact previous response shape (no field).
      const appBundleSafety = status?.ok === true ? getUpdateAppBundleSafety({ root }) : null;
      return pluginJson(c, {
        ...status,
        ...(appBundleSafety ? { appBundleSafety } : {}),
        activeTasks: activePromptTaskCount(),
      });
    } catch { return updateNoStoreError(c, 'update_failed', 'the local update status could not be read'); }
  });

  app.post('/api/v1/updates/check', async (c) => {
    const root = updateRoot();
    if (!root) return updateNoStoreError(c, 'update_root_not_configured', 'no managed update install root is configured; set SHALL_UPDATE_ROOT and retry', 503);
    const parsed = await readPluginJsonBody(c);
    if (!parsed.ok) return updateNoStoreError(c, 'invalid_body', 'request body must be a JSON object', 400);
    const selectedSource = updateSourceSelection(parsed.body.sourceDir);
    if (!selectedSource.ok) return updateNoStoreError(c, selectedSource.code, selectedSource.error, selectedSource.status);
    try {
      return pluginJson(c, { ...checkUpdatesNow({ root, source: selectedSource.source }), activeTasks: activePromptTaskCount() });
    } catch { return updateNoStoreError(c, 'update_failed', 'the local update check could not be completed'); }
  });

  app.post('/api/v1/updates/preview', async (c) => {
    const root = updateRoot();
    if (!root) return updateNoStoreError(c, 'update_root_not_configured', 'no managed update install root is configured; set SHALL_UPDATE_ROOT and retry', 503);
    const parsed = await readPluginJsonBody(c);
    if (!parsed.ok) return updateNoStoreError(c, 'invalid_body', 'request body must be a JSON object', 400);
    const candidateId = parsed.body.candidateId ?? undefined;
    if (candidateId !== undefined && typeof candidateId !== 'string') return updateNoStoreError(c, 'invalid_candidate', 'candidateId must be a string when supplied', 400);
    const activeTasks = activePromptTaskCount(); // server-derived; any client activeTasks is ignored
    try {
      return pluginJson(c, { ...previewUpdates({ root, candidateId, activeTasks: activeTasks === null ? undefined : activeTasks }), activeTasks });
    } catch { return updateNoStoreError(c, 'update_failed', 'the local update preview could not be completed'); }
  });

  app.post('/api/v1/updates/apply', async (c) => {
    const root = updateRoot();
    if (!root) return updateNoStoreError(c, 'update_root_not_configured', 'no managed update install root is configured; set SHALL_UPDATE_ROOT and retry', 503);
    const parsed = await readPluginJsonBody(c);
    if (!parsed.ok) return updateNoStoreError(c, 'invalid_body', 'request body must be a JSON object', 400);
    const consentToken = parsed.body.consentToken;
    if (consentToken !== undefined && typeof consentToken !== 'string') return updateNoStoreError(c, 'invalid_consent_token', 'consentToken must be the string issued by preview', 400);
    const candidateId = parsed.body.candidateId ?? undefined;
    if (candidateId !== undefined && typeof candidateId !== 'string') return updateNoStoreError(c, 'invalid_candidate', 'candidateId must be a string when supplied', 400);
    const activeTasks = activePromptTaskCount(); // server-derived; any client activeTasks is ignored
    try {
      // The consent token is only passed to the engine; it is never logged or
      // echoed in an error/response by this route.
      return pluginJson(c, applyUpdates({ root, candidateId, consentToken, activeTasks: activeTasks === null ? undefined : activeTasks }));
    } catch { return updateNoStoreError(c, 'update_failed', 'the local update could not be applied'); }
  });

  app.post('/api/v1/updates/rollback', async (c) => {
    const root = updateRoot();
    if (!root) return updateNoStoreError(c, 'update_root_not_configured', 'no managed update install root is configured; set SHALL_UPDATE_ROOT and retry', 503);
    const parsed = await readPluginJsonBody(c);
    if (!parsed.ok) return updateNoStoreError(c, 'invalid_body', 'request body must be a JSON object', 400);
    const { confirm } = parsed.body;
    const backupId = parsed.body.backupId ?? undefined;
    if (backupId !== undefined && typeof backupId !== 'string') return updateNoStoreError(c, 'invalid_backup', 'backupId must be a string when supplied', 400);
    try {
      // The engine itself refuses anything except explicit confirm === true.
      return pluginJson(c, rollbackUpdates({ root, backupId, confirm }));
    } catch { return updateNoStoreError(c, 'update_failed', 'the local update could not be rolled back'); }
  });

  app.post('/api/v1/updates/channel', async (c) => {
    const root = updateRoot();
    if (!root) return updateNoStoreError(c, 'update_root_not_configured', 'no managed update install root is configured; set SHALL_UPDATE_ROOT and retry', 503);
    const parsed = await readPluginJsonBody(c);
    if (!parsed.ok) return updateNoStoreError(c, 'invalid_body', 'request body must be a JSON object', 400);
    const { channel } = parsed.body;
    if (typeof channel !== 'string' || !UPDATE_CHANNELS.includes(channel)) {
      return updateNoStoreError(c, 'invalid_channel', `channel must be one of ${UPDATE_CHANNELS.join(', ')}`, 400);
    }
    try {
      return pluginJson(c, setUpdateEngineChannel({ root, channel }));
    } catch { return updateNoStoreError(c, 'update_failed', 'the update channel could not be changed'); }
  });

  // --- V3.0 plugin registry and versioned artifacts ---------------------------
  app.get('/api/v1/plugins', (c) => c.json({ plugins: plugins.list() }));
  app.post('/api/v1/plugins/install', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.install(body.manifest ?? body, { source: body.source ?? 'local' });
      stampPluginEvents(c, before);
      return c.json(result, 201);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/plugins/:id', (c) => { const p = plugins.get(c.req.param('id')); return p ? c.json(p) : c.json({ error: 'plugin not found' }, 404); });
  app.patch('/api/v1/plugins/:id/config', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.configure(c.req.param('id'), body.config ?? body);
      stampPluginEvents(c, before);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/plugins/:id/enable', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.enable(c.req.param('id'), { acknowledgePermissions: body.acknowledgePermissions === true });
      stampPluginEvents(c, before);
      return c.json(result);
    }
    catch (error) { return c.json({ error: error.message, code: 'plugin/permission-ack-required' }, /acknowledgement/.test(error.message) ? 409 : 400); }
  });
  app.post('/api/v1/plugins/:id/disable', (c) => {
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.disable(c.req.param('id'));
      stampPluginEvents(c, before);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/plugins/:id/suspend', (c) => {
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.suspend(c.req.param('id'));
      stampPluginEvents(c, before);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/plugins/:id/update', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.update(c.req.param('id'), body.manifest ?? body);
      stampPluginEvents(c, before);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/plugins/:id/rollback', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.rollback(c.req.param('id'), body.version);
      stampPluginEvents(c, before);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/plugins/:id/events', (c) => {
    try { return c.json({ events: pluginEventsForRequest(c, c.req.param('id')) }); }
    catch (error) { return productError(c, error); }
  });
  app.delete('/api/v1/plugins/:id', (c) => { try { return c.json(plugins.remove(c.req.param('id'))); } catch (error) { return productError(c, error); } });

  app.get('/api/v1/artifacts', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    try { return c.json({ artifacts: artifactListForRequest(c, { projectId, promptId: c.req.query('promptId') ?? null, kind: c.req.query('kind') ?? null }) }); }
    catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/artifacts', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    // Attribution comes from the verified session principal when one exists;
    // the legacy (session-free) path keeps the old body/default attribution.
    const createdBy = c.get('authContext') ? ownerIdForRequest(c) : (body.createdBy ?? bootstrap.owner.id);
    try { return c.json(artifacts.create({ ...body, createdBy }), 201); }
    catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/artifacts/:id', (c) => {
    try { return c.json(artifacts.get(c.req.param('id'), { projectId: c.req.query('projectId') ?? null, withContent: c.req.query('content') !== '0' })); }
    catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/artifacts/:id/versions', (c) => {
    try { return c.json({ versions: artifacts.versions(c.req.param('id'), { projectId: c.req.query('projectId') ?? null, withContent: c.req.query('content') === '1' }) }); }
    catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/artifacts/:id/versions', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const createdBy = c.get('authContext') ? ownerIdForRequest(c) : (body.createdBy ?? bootstrap.owner.id);
    try { return c.json(artifacts.addVersion(c.req.param('id'), { ...body, createdBy }), 201); }
    catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/artifacts/:id/restore', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const createdBy = c.get('authContext') ? ownerIdForRequest(c) : (body.createdBy ?? bootstrap.owner.id);
    try { return c.json(artifacts.restore(c.req.param('id'), body.version, { projectId: body.projectId ?? null, createdBy })); }
    catch (error) { return productError(c, error); }
  });
  app.delete('/api/v1/artifacts/:id', (c) => { try { return c.json(artifacts.remove(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/artifacts/:id/download', (c) => {
    try {
      const artifact = artifacts.get(c.req.param('id'), { projectId: c.req.query('projectId') ?? null, withContent: true });
      return new Response(artifact.content ?? '', { status: 200, headers: { 'content-type': `${artifact.mime}; charset=utf-8`, 'content-disposition': `attachment; filename="${artifact.title.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80) || 'artifact'}.txt"` } });
    } catch (error) { return productError(c, error); }
  });

  // --- V4.0 prompt traceability, strategic objectives and independent QA ------
  app.post('/api/v1/prompts/:id/requirements', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.projectId) return c.json({ error: 'projectId is required' }, 400);
    try { return c.json({ requirements: traceability.addRequirements(c.req.param('id'), { projectId: body.projectId, requirements: body.requirements }) }, 201); }
    catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/prompts/:id/traceability', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    try {
      if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
      return c.json({ promptId: c.req.param('id'), ...traceability.matrix({ projectId, promptId: c.req.param('id') }) });
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/traceability', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    try { return c.json({ projectId, ...traceability.matrix({ projectId }) }); } catch (error) { return productError(c, error); }
  });
  app.patch('/api/v1/requirements/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(traceability.update(c.req.param('id'), body)); } catch (error) { return productError(c, error); }
  });

  app.get('/api/v1/objectives', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    const status = c.req.query('status') ?? null;
    return c.json({ objectives: objectives.list({ projectId, status }) });
  });
  app.post('/api/v1/objectives', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(objectives.create({ ...body, owner: body.owner ?? bootstrap.owner.display_name ?? 'Owner' }), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/objectives/:id', (c) => { const o = objectives.get(c.req.param('id')); return o ? c.json(o) : c.json({ error: 'objective not found' }, 404); });
  app.patch('/api/v1/objectives/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const current = objectives.get(c.req.param('id'));
      if (!current) return c.json({ error: 'objective not found' }, 404);
      if (current.projectId && body.projectId && body.projectId !== current.projectId) return c.json({ error: 'objective not found in the explicit project' }, 404);
      if (!current.projectId && body.projectId) {
        const patch = { ...body }; delete patch.projectId;
        db.prepare('UPDATE objectives SET project_id = ? WHERE id = ?').run(body.projectId, current.id);
        return c.json(objectives.update(current.id, patch));
      }
      return c.json(objectives.update(current.id, body));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/objectives/:id/milestones', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const current = objectives.get(c.req.param('id'));
      if (!current) return c.json({ error: 'objective not found' }, 404);
      if (body.projectId && current.projectId && body.projectId !== current.projectId) return c.json({ error: 'objective not found in the explicit project' }, 404);
      return c.json(objectives.addMilestone(current.id, body), 201);
    } catch (error) { return productError(c, error); }
  });
  app.patch('/api/v1/objective-milestones/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const row = db.prepare(`SELECT m.id, o.project_id FROM objective_milestones m JOIN objectives o ON o.id = m.objective_id WHERE m.id = ?`).get(c.req.param('id'));
      if (!row || (body.projectId && row.project_id && body.projectId !== row.project_id)) return c.json({ error: 'milestone not found in the explicit project' }, 404);
      return c.json(objectives.updateMilestone(row.id, body));
    } catch (error) { return productError(c, error); }
  });

  app.get('/api/v1/verification/runs', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ runs: verification.listRuns({ projectId, status: c.req.query('status') ?? null }) });
  });
  app.post('/api/v1/verification/runs', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(verification.createRun(body), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/verification/runs/:id', (c) => { const r = verification.getRun(c.req.param('id')); return r ? c.json(r) : c.json({ error: 'verification run not found' }, 404); });
  app.post('/api/v1/verification/runs/:id/findings', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(verification.addFinding(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); }
  });
  app.patch('/api/v1/verification/findings/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(verification.updateFinding(c.req.param('id'), body)); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/verification/runs/:id/complete', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(verification.completeRun(c.req.param('id'), body)); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/verification/runs/:id/cancel', (c) => { try { return c.json(verification.cancelRun(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/verification/readiness', (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'projectId is required' }, 400);
    try { return c.json(verification.readiness({ projectId })); } catch (error) { return productError(c, error); }
  });

  // --- V6.0 permission engine (Auto / Manual / Full Admin Access) -------------
  app.get('/api/v1/permissions/status', (c) => { const projectId = c.req.query('projectId') ?? null; if (!projectId) return c.json({ modes: ['auto','manual','full_admin'], activeGrants: [], note: 'Project scope required for grants.' }); try { return c.json(permissions.effective({ projectId, userId: c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/permissions/grants', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(permissions.createGrant({ ...body, userId: bootstrap.owner.id, mode: 'full_admin' }), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/permissions/grants/:id/revoke', async (c) => { const body = await c.req.json().catch(() => ({})); try { const revoked = permissions.revokeGrant(c.req.param('id'), { reason: body.reason ?? 'owner revoked', userId: bootstrap.owner.id }); const abortedRuns = abortPermissionRuns(revoked.id); return c.json({ ...revoked, abortedRuns }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/permissions/revoke-all', async (c) => { const body = await c.req.json().catch(() => ({})); try { const active = permissions.listGrants({ projectId: body.projectId ?? null, userId: bootstrap.owner.id }); const result = permissions.revokeAll({ projectId: body.projectId ?? null, userId: bootstrap.owner.id, reason: body.reason ?? 'owner emergency stop' }); let abortedRuns = 0; for (const grant of active) abortedRuns += abortPermissionRuns(grant.id); return c.json({ ...result, abortedRuns }); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/permissions/audit', (c) => { try { const projectId = c.req.query('projectId') ?? null; const limit = Number(c.req.query('limit') ?? 100); if (c.get('authContext') && projectId) return c.json({ events: permissionEventsForRequest(c, { projectId, limit }) }); return c.json({ events: permissions.events({ projectId, userId: c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id, limit }) }); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/permission-proposals', (c) => { try { const projectId = c.req.query('projectId') ?? null; if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404); return c.json({ proposals: permissions.listProposals({ projectId, userId: c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id, state: c.req.query('state') ?? 'pending' }), manualApproval: 'Approve once permits one state-changing run; reject cancels it. No automatic approval and no paid fallback.' }); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/permission-proposals/:id', (c) => { try { const p = permissions.getProposal(c.req.param('id')); const selfId = c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id; if (!p || p.userId !== selfId) return c.json({ error: 'permission proposal not found' }, 404); return c.json(p); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/permission-proposals/:id/decide', async (c) => { const body = await c.req.json().catch(() => ({})); try { const proposal = permissions.decideProposal(c.req.param('id'), { userId: c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id, decision: body.decision ?? 'reject', note: body.note ?? null }); const prompt = proposal.promptId ? db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(proposal.promptId) : null; let promptStatus = prompt?.status ?? null; if (prompt) { if (proposal.state === 'approved' && prompt.status === 'waiting') { db.prepare("UPDATE prompt_runs SET status='queued', updated_at=? WHERE id=?").run(new Date().toISOString(), prompt.id); promptStatus = 'queued'; pushStep(prompt.id, 'Manual proposal approved once', `proposal ${proposal.id} · one-shot owner approval; policy gates still apply`); scheduler.kick(); } else if (proposal.state === 'rejected' && ['waiting','queued'].includes(prompt.status)) { db.prepare("UPDATE prompt_runs SET status='cancelled', completed_at=?, updated_at=? WHERE id=?").run(new Date().toISOString(), new Date().toISOString(), prompt.id); promptStatus = 'cancelled'; pushStep(prompt.id, 'Manual proposal rejected', `proposal ${proposal.id} · ${body.note ?? 'owner rejected'}`); } } return c.json({ proposal, promptId: proposal.promptId ?? null, promptStatus }); } catch (error) { return productError(c, error); } });

  // --- V6.0 Game Studio foundation -------------------------------------------
  app.get('/api/v1/game-studio/games', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    const authContext = c.get('authContext') ?? null;
    if (!authContext) return c.json({ games: gameStudio.listGames({ projectId }) });
    const accessible = authzAccessibleIds(authContext, 'game', 'read');
    if (projectId) {
      const allowed = new Set(accessible);
      return c.json({ games: gameStudio.listGames({ projectId }).filter((game) => allowed.has(game.id)) });
    }
    // listGames() slices the global top-200 window inside SQL; for a session
    // principal select the w58-visible ids first so an inaccessible game can
    // never consume a slot, then materialise the same view shape.
    const rows = db.prepare(`SELECT id FROM game_projects
      WHERE id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC, rowid DESC LIMIT 200`)
      .all(JSON.stringify(accessible));
    const games = rows.map((row) => {
      const game = gameStudio.getGame(row.id);
      if (!game) return null;
      const { gddVersions, ...rest } = game;
      return { ...rest, gddVersionCount: gddVersions.length };
    }).filter(Boolean);
    return c.json({ games });
  });
  app.post('/api/v1/game-studio/games', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.createGame(body), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id', (c) => { const g = gameStudio.getGame(c.req.param('id')); return g ? c.json(g) : c.json({ error: 'game project not found' }, 404); });
  app.post('/api/v1/game-studio/games/:id/gdd', (c) => { try { return c.json(gameStudio.generateGdd(c.req.param('id')), 201); } catch (error) { return productError(c, error); } });
  // V6.4 A05 last slice: the static engine adapter catalogue is shared with any
  // signed-in session. Detected registry rows (local install paths/configured
  // state) stay visible only to the instance owner; discover/configure remain
  // owner-only mutators on the gate fallthrough.
  app.get('/api/v1/game-studio/engines', (c) => {
    const ctx = c.get('authContext') ?? null;
    const engines = !ctx || authIsInstanceOwner(ctx) ? gameStudio.listEngines() : [];
    return c.json({ engines, adapters: ['unreal','unity','godot'] });
  });
  app.post('/api/v1/game-studio/engines/discover', (c) => { try { return c.json({ engines: gameStudio.discoverEngines() }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/engines/:id/configure', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.setEngineConfigured(c.req.param('id'), body.configured !== false)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/scaffold', (c) => { try { const result = gameStudio.scaffoldGame(c.req.param('id')); return c.json({ ...result, game: gameStudio.getGame(c.req.param('id')) }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/gdd/:gddId/approve', async (c) => { const body = await c.req.json().catch(() => ({})); try { const gdd = gameStudio.getGdd(c.req.param('gddId')); if (!gdd || gdd.gameId !== c.req.param('id')) return c.json({ error: 'GDD not found for this game' }, 404); return c.json(gameStudio.approveGdd(c.req.param('gddId'), { userId: bootstrap.owner.id, note: body.note ?? null })); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/budget', (c) => { try { return c.json(gameStudio.getBudget(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/budget', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.setBudget(c.req.param('id'), { monthlyLimitCents: body.monthlyLimitCents })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/cost-checks', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.checkCostIntent(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/cost-events', (c) => { try { return c.json({ events: gameStudio.listCostEvents(c.req.param('id')) }); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/creative-providers', (c) => c.json({ providers: gameCreativeProvidersForRequest(c), categories: GAME_CREATIVE_CATEGORIES, costClasses: GAME_COST_CLASSES, note: 'Catalogue only. connected=true means a local procedural integration exists; no external provider is connected.' }));
  app.post('/api/v1/game-studio/creative-providers', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.registerCreativeProvider({ name: body.name, categories: body.categories, license: body.license ?? null, costClass: body.costClass ?? 'free', notes: body.notes ?? null }), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/assets', (c) => { try { return c.json({ assets: gameStudio.listAssets({ gameId: c.req.param('id'), kind: c.req.query('kind') ?? null }) }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/assets', async (c) => { const body = await c.req.json().catch(() => ({})); try { if (body.kind === 'character') return c.json(gameStudio.createCharacter(c.req.param('id'), { name: body.name, palette: body.palette ?? 'ember' }), 201); if (body.kind === 'world') return c.json(gameStudio.createWorld(c.req.param('id'), { name: body.name, theme: body.theme ?? 'meadow', seed: body.seed ?? null }), 201); if (body.kind === 'animation') return c.json(gameStudio.createAnimation(c.req.param('id'), { name: body.name, characterAssetId: body.characterAssetId, clip: body.clip ?? 'idle', durationMs: body.durationMs ?? 900 }), 201); if (body.kind === 'audio') return c.json(gameStudio.createAudioCue(c.req.param('id'), { name: body.name, waveform: body.waveform ?? 'sine', baseHz: body.baseHz ?? 440, durationMs: body.durationMs ?? 800, notes: Array.isArray(body.notes) ? body.notes : undefined }), 201); if (body.kind === 'cinematic') return c.json(gameStudio.createCinematic(c.req.param('id'), { name: body.name, scene: body.scene ?? 'arrival', characterAssetId: body.characterAssetId || null }), 201); return c.json({ error: 'kind must be character, world, animation, audio or cinematic' }, 400); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/assets/import', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.importCreativeAsset(c.req.param('id'), { kind: body.kind ?? 'character', name: body.name, svgText: body.svgText }), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/assets/:id', (c) => { const asset = gameStudio.getAsset(c.req.param('id')); return asset ? c.json(asset) : c.json({ error: 'asset not found' }, 404); });
  app.post('/api/v1/game-studio/assets/:id/check', (c) => { try { return c.json(gameStudio.checkAnimation(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/assets/:id/approve', (c) => { try { return c.json(gameStudio.approveAsset(c.req.param('id'), { userId: bootstrap.owner.id })); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/monetization', (c) => { try { return c.json(gameStudio.getMonetization(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/monetization/policy', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.setMonetizationPolicy(c.req.param('id'), { sandboxEnabled: body.sandboxEnabled === true, realPaymentsEnabled: body.realPaymentsEnabled === true, adsEnabled: body.adsEnabled === true })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/monetization/earn', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.earnSandboxSparks(c.req.param('id'), { sparks: body.sparks, reason: body.reason ?? 'sandbox play reward' })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/monetization/purchase', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.purchaseSandboxProduct(c.req.param('id'), { productId: body.productId })); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/builds', (c) => { try { return c.json({ jobs: gameBuilds.listJobs({ gameId: c.req.param('id') }), targets: Object.entries(GAME_BUILD_TARGETS).map(([id, spec]) => ({ id, label: spec.label, steps: spec.steps })) }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/builds', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameBuilds.createJob({ gameId: c.req.param('id'), target: body.target }), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/builds/:id', (c) => { const job = gameBuilds.getJob(c.req.param('id')); return job ? c.json(job) : c.json({ error: 'build job not found' }, 404); });
  app.post('/api/v1/game-studio/builds/:id/run', (c) => { const job = gameBuilds.getJob(c.req.param('id')); if (!job) return c.json({ error: 'build job not found' }, 404); if (['running','completed'].includes(job.status)) return c.json(job, 202); try { void gameBuilds.runJob(job.id).catch(() => {}); return c.json(gameBuilds.getJob(job.id), 202); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/play-profile', (c) => { try { return c.json(gameStudio.getPlayProfile(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/play-defaults', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.setGamePlayDefaults(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/godot-project', (c) => { try { return c.json(gameStudio.createGodotProject(c.req.param('id')), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/godot-reference', (c) => { try { return c.json(gameStudio.createGodotReferenceProject(c.req.param('id')), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/godot-export', (c) => { try { return c.json(gameStudio.exportGodotWeb(c.req.param('id')), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/godot-macos-export', (c) => { try { return c.json(gameStudio.exportGodotMacOS(c.req.param('id')), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/workforce/roles', (c) => { try { return c.json({ roles: gameStudio.listGameRoles({ gameId: c.req.query('gameId') ?? null }), boundary: 'Production role planning only; assignments do not execute agents, grant permissions or hire/pay anyone.' }); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/workforce', (c) => { try { return c.json({ roles: gameStudio.listGameRoles({ gameId: c.req.param('id') }), assignments: gameStudio.listGameAssignments(c.req.param('id')), agents: gameStudio.listGameAgents(c.req.param('id')) }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/workforce/assign', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.assignGameRole(c.req.param('id'), { roleSlug: body.roleSlug, assignee: body.assignee ?? 'Owner-planned', status: body.status ?? 'planned', notes: body.notes ?? null, agentId: body.agentId ?? null }), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/workforce/remove', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.removeGameRole(c.req.param('id'), body.roleSlug)); } catch (error) { return productError(c, error); } });

  // --- V5.0 Proactive Intelligence -------------------------------------------
  app.get('/api/v1/intelligence/scan/status', (c) => c.json(proactiveScheduler ? proactiveScheduler.status() : { enabled: false, running: false, intervalMs: 0, last: null, recent: [] }));
  app.post('/api/v1/intelligence/scan/schedule', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!proactiveScheduler) return c.json({ error: 'proactive scheduler is disabled' }, 400);
    try {
      const current = proactiveScheduler.status();
      const enabled = typeof body.enabled === 'boolean' ? body.enabled : current.enabled;
      const intervalMs = body.intervalMs == null ? current.intervalMs : Number(body.intervalMs);
      if (!Number.isInteger(intervalMs) || intervalMs < 50 || intervalMs > 86400000) return c.json({ error: 'scan intervalMs must be an integer between 50 and 86400000' }, 400);
      const status = proactiveScheduler.configure({ enabled, intervalMs });
      db.prepare("INSERT INTO proactive_scan_settings (id,enabled,interval_ms,updated_at) VALUES ('default',?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, interval_ms=excluded.interval_ms, updated_at=excluded.updated_at").run(enabled ? 1 : 0, intervalMs, new Date().toISOString());
      return c.json(status);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/intelligence/scan', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const projectId = body.projectId ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    try {
      if (proactiveScheduler) {
        const run = await proactiveScheduler.runOnce({ trigger: 'manual', projectId });
        if (run.status === 'failed') return c.json({ error: run.error || 'proactive scan failed' }, 500);
        return c.json({ ...run, scannedAt: run.finishedAt });
      }
      return c.json(proactive.scan({ projectId }));
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/intelligence/findings', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    const status = c.req.query('status') ?? 'open';
    const findings = proactive.list({ projectId, status, severity: c.req.query('severity') ?? null, category: c.req.query('category') ?? null });
    return c.json({ projectId, findings, summary: proactive.summary({ projectId }) });
  });
  app.get('/api/v1/intelligence/findings/:id', (c) => { const f = proactive.get(c.req.param('id')); return f ? c.json(f) : c.json({ error: 'finding not found' }, 404); });
  app.post('/api/v1/intelligence/findings/:id/action', async (c) => {
    const body = await c.req.json().catch(() => ({})); const finding = proactive.get(c.req.param('id'));
    if (!finding || (body.projectId && finding.projectId && finding.projectId !== body.projectId)) return c.json({ error: 'finding not found in the explicit project' }, 404);
    if (!finding.projectId) return c.json({ error: 'finding has no project scope; cannot create an Action Required item' }, 400);
    if (finding.actionItemId) return c.json({ error: 'finding is already linked to an action item' }, 400);
    if (!['open','acknowledged','snoozed'].includes(finding.status)) return c.json({ error: 'only active findings can be converted to an action item' }, 400);
    const evidence = finding.evidence.map((e) => JSON.stringify(e)).join('\n').slice(0, 2000);
    const detail = `Proactive finding: ${finding.title}\nSeverity: ${finding.severity}\nCategory: ${finding.category}\nTechnical impact: ${finding.technicalImpact || '—'}\nBusiness impact: ${finding.businessImpact || '—'}\nRecommended response: ${finding.recommendedResponse || '—'}\nEvidence:\n${evidence}`.slice(0, 4000);
    try {
      const actionItem = actionCenter.create({ projectId: finding.projectId, title: `Review proactive finding: ${finding.title}`.slice(0, 240), kind: 'review', detail, requestedBy: 'proactive_finding', options: ['investigate', 'acknowledge', 'dismiss'] });
      const updated = proactive.linkFindingAction(finding.id, actionItem.id);
      return c.json({ finding: updated, actionItem }, 201);
    } catch (error) { return productError(c, error); }
  });
  app.patch('/api/v1/intelligence/findings/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const finding = proactive.get(c.req.param('id'));
      if (!finding) return c.json({ error: 'finding not found' }, 404);
      if (body.action === 'policy') return c.json(proactive.setPolicy(finding.id, body.policy));
      return c.json(proactive.act(finding.id, body));
    } catch (error) { return productError(c, error); }
  });
  app.patch('/api/v1/intelligence/findings/:id/policy', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(proactive.setPolicy(c.req.param('id'), body.policy)); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/intelligence/webhook/capabilities', (c) => c.json({ configuredOrigins: [...proactiveWebhook.allowlist], secretConfigured: Boolean(proactiveWebhook.secret), note: 'External webhooks are sent only to these owner-allowlisted origins; the HMAC secret is never returned.' }));

  app.post('/api/v1/intelligence/findings/:id/os-notify', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { const result = await proactiveOsNotifier.notify(c.req.param('id'), { actor: bootstrap.owner.id, dryRun: body?.dryRun === true }); return c.json(result, result.delivered ? 201 : 200); }
    catch (error) { return productError(c, error); }
  });

  app.post('/api/v1/intelligence/findings/:id/webhook', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = await proactiveWebhook.deliver(c.req.param('id'), { url: body?.url, actor: bootstrap.owner.id, dryRun: body?.dryRun === true });
      return c.json(result, result.delivered ? 201 : 200);
    } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Owner-authorized proactive policy delivery -------------------------
  // Explicit owner invocation only: a stored response_policy never runs from
  // scan/scheduler. Dry runs write nothing; auto_remediate is refused by the
  // runner before any write. Deliveries are in-app notifications or linked
  // Action Required review items — never remediation, work items or prompts.
  app.post('/api/v1/intelligence/policies/run', async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    try { return c.json(proactivePolicyRunner.runOnce(body)); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/intelligence/policies/status', (c) => {
    try { return c.json(proactivePolicyRunner.status()); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/intelligence/policies/deliveries', (c) => {
    const rawLimit = c.req.query('limit');
    let limit;
    if (rawLimit !== undefined) {
      limit = Number(rawLimit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) return c.json({ error: 'limit must be an integer between 1 and 500' }, 400);
    }
    const outcome = c.req.query('outcome');
    if (outcome !== undefined && !['delivered', 'failed'].includes(outcome)) return c.json({ error: 'outcome must be delivered or failed' }, 400);
    try {
      return c.json({ deliveries: proactivePolicyRunner.listDeliveries({ findingId: c.req.query('findingId') || null, outcome: outcome || null, limit }) });
    } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Missions lifecycle / replanning / immutable history ---------------
  app.get('/api/v1/missions', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ missions: missions.list({ projectId, missionStatus: c.req.query('missionStatus') ?? null, status: c.req.query('status') ?? null }) });
  });
  app.post('/api/v1/missions', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (body.projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(body.projectId)) return c.json({ error: 'project not found' }, 404);
    try { return c.json(missions.create(body), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/missions/:id', (c) => {
    const m = missions.get(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!m || (projectId && m.projectId !== projectId)) return c.json({ error: 'mission not found in the explicit project' }, 404);
    return c.json(m);
  });
  app.patch('/api/v1/missions/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const m = missions.get(c.req.param('id')); if (!m) return c.json({ error: 'mission not found' }, 404);
      if (body.projectId && body.projectId !== m.projectId) return c.json({ error: 'mission not found in the explicit project' }, 404);
      const patch = { ...body }; delete patch.projectId;
      return c.json(missions.update(m.id, patch, { actor: body.actor ?? 'owner' }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/missions/:id/transition', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const m = missions.get(c.req.param('id')); if (!m) return c.json({ error: 'mission not found' }, 404);
      if (body.projectId && body.projectId !== m.projectId) return c.json({ error: 'mission not found in the explicit project' }, 404);
      return c.json(missions.transition(m.id, body));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/missions/:id/replan', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const m = missions.get(c.req.param('id')); if (!m) return c.json({ error: 'mission not found' }, 404);
      if (body.projectId && body.projectId !== m.projectId) return c.json({ error: 'mission not found in the explicit project' }, 404);
      return c.json(missions.replan(m.id, body));
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/missions/:id/history', (c) => {
    const m = missions.get(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!m || (projectId && m.projectId !== projectId)) return c.json({ error: 'mission not found in the explicit project' }, 404);
    return c.json({ missionId: m.id, history: missions.history(m.id) });
  });

  // --- V5 Wave-2 Mission execution ledger -----------------------------------
  // All actors below are bound server-side: owner-only operations use the
  // persisted mission owner label, worker operations use the step's persisted
  // assignee, and verification uses the owner when independent of the assignee.
  // A request-body `actor` is never read here. The runtime has one
  // authenticated principal (the bootstrapped owner, via the local trust fence
  // and optional SHALL_API_TOKEN), so worker/verifier actions are recorded via
  // the persisted assignment rather than a separate worker login.
  const missionForExecution = (c, body) => {
    const mission = missions.get(c.req.param('id'));
    if (!mission) return { error: { status: 404, error: 'mission not found' } };
    const scoped = scopeErrorFor(c, mission, body, 'mission not found in the explicit project');
    if (scoped) return { error: scoped };
    return { mission };
  };
  app.get('/api/v1/missions/:id/execution', (c) => {
    const found = missionForExecution(c, null);
    if (found.error) return c.json({ error: found.error.error }, found.error.status);
    return c.json(missions.execution(found.mission.id));
  });
  app.post('/api/v1/missions/:id/execution/authorize', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const found = missionForExecution(c, body);
    if (found.error) return c.json({ error: found.error.error }, found.error.status);
    try {
      return c.json(missions.authorizeExecution(found.mission.id, {
        actor: missionOwnerActor(found.mission), note: body?.note ?? null, limits: body?.limits ?? {}, idempotencyKey: body?.idempotencyKey ?? null,
      }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/missions/:id/execution/steps', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const found = missionForExecution(c, body);
    if (found.error) return c.json({ error: found.error.error }, found.error.status);
    try {
      return c.json(missions.queueSteps(found.mission.id, {
        steps: body?.steps, actor: missionOwnerActor(found.mission), authorizationId: body?.authorizationId ?? null, idempotencyKey: body?.idempotencyKey ?? null,
      }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/missions/:id/execution/steps/:stepKey/assign', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const found = missionForExecution(c, body);
    if (found.error) return c.json({ error: found.error.error }, found.error.status);
    try {
      return c.json(missions.assignStep(found.mission.id, c.req.param('stepKey'), {
        assignee: body?.assignee, actor: missionOwnerActor(found.mission), authorizationId: body?.authorizationId ?? null, idempotencyKey: body?.idempotencyKey ?? null,
      }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/missions/:id/execution/steps/:stepKey/start', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const found = missionForExecution(c, body);
    if (found.error) return c.json({ error: found.error.error }, found.error.status);
    const step = missionStep(found.mission, c.req.param('stepKey'));
    if (!step) return c.json({ error: `step "${c.req.param('stepKey')}" not found` }, 404);
    if (!step.assignee) return c.json({ error: `step "${step.key}" must be assigned before it can start` }, 400);
    try {
      return c.json(missions.startStep(found.mission.id, step.key, {
        actor: step.assignee, authorizationId: body?.authorizationId ?? null, idempotencyKey: body?.idempotencyKey ?? null,
      }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/missions/:id/execution/steps/:stepKey/submit', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const found = missionForExecution(c, body);
    if (found.error) return c.json({ error: found.error.error }, found.error.status);
    const step = missionStep(found.mission, c.req.param('stepKey'));
    if (!step) return c.json({ error: `step "${c.req.param('stepKey')}" not found` }, 404);
    if (!step.assignee) return c.json({ error: `step "${step.key}" is not assigned` }, 400);
    try {
      return c.json(missions.submitStep(found.mission.id, step.key, {
        evidence: body?.evidence, summary: body?.summary ?? null, actualCostUsd: 0,
        actor: step.assignee, authorizationId: body?.authorizationId ?? null, idempotencyKey: body?.idempotencyKey ?? null,
      }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/missions/:id/execution/steps/:stepKey/verify', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const found = missionForExecution(c, body);
    if (found.error) return c.json({ error: found.error.error }, found.error.status);
    const step = missionStep(found.mission, c.req.param('stepKey'));
    if (!step) return c.json({ error: `step "${c.req.param('stepKey')}" not found` }, 404);
    const ownerActor = missionOwnerActor(found.mission);
    if (step.assignee === ownerActor) return c.json({ error: 'independent verification requires an authenticated verifier other than the assignee; the single-principal local runtime cannot record that verification' }, 403);
    try {
      return c.json(missions.verifyStep(found.mission.id, step.key, {
        decision: body?.decision ?? 'accept', evidence: body?.evidence ?? null, note: body?.note ?? null,
        actor: ownerActor, authorizationId: body?.authorizationId ?? null, idempotencyKey: body?.idempotencyKey ?? null,
      }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/missions/:id/execution/stop', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const found = missionForExecution(c, body);
    if (found.error) return c.json({ error: found.error.error }, found.error.status);
    try {
      return c.json(missions.stopExecution(found.mission.id, {
        condition: body?.condition, reason: body?.reason, actor: missionOwnerActor(found.mission), idempotencyKey: body?.idempotencyKey ?? null,
      }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/missions/:id/execution/escalations', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const found = missionForExecution(c, body);
    if (found.error) return c.json({ error: found.error.error }, found.error.status);
    try {
      return c.json(missions.escalateExecution(found.mission.id, {
        reason: body?.reason, condition: body?.condition ?? 'owner_attention', stepKey: body?.stepKey ?? null,
        actor: missionOwnerActor(found.mission), authorizationId: body?.authorizationId ?? null, idempotencyKey: body?.idempotencyKey ?? null,
      }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/missions/:id/execution/escalations/:escalationId/resolve', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const found = missionForExecution(c, body);
    if (found.error) return c.json({ error: found.error.error }, found.error.status);
    try {
      return c.json(missions.resolveEscalation(found.mission.id, {
        escalationId: c.req.param('escalationId'), resolution: body?.resolution, actor: missionOwnerActor(found.mission),
        idempotencyKey: body?.idempotencyKey ?? null,
      }));
    } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Engineering Reality Engine ---------------------------------------
  app.get('/api/v1/reality/capabilities', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ projectId, capabilities: reality.list({ projectId, state: c.req.query('state') ?? null }) });
  });
  app.post('/api/v1/reality/capabilities', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(reality.create(body), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/reality/capabilities/:id', (c) => {
    const cap = reality.get(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!cap || (projectId && cap.projectId !== projectId)) return c.json({ error: 'capability not found in the explicit project' }, 404);
    return c.json(cap);
  });
  app.patch('/api/v1/reality/capabilities/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const cap = reality.get(c.req.param('id')); if (!cap) return c.json({ error: 'capability not found' }, 404);
      if (body.projectId && body.projectId !== cap.projectId) return c.json({ error: 'capability not found in the explicit project' }, 404);
      const patch = { ...body }; delete patch.projectId;
      return c.json(reality.update(cap.id, patch));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/reality/capabilities/:id/evidence', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const cap = reality.get(c.req.param('id')); if (!cap) return c.json({ error: 'capability not found' }, 404);
      if (body.projectId && body.projectId !== cap.projectId) return c.json({ error: 'capability not found in the explicit project' }, 404);
      const { projectId: _ignored, ...evidence } = body;
      return c.json(reality.addEvidence(cap.id, evidence), 201);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/reality/capabilities/:id/revision', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const cap = reality.get(c.req.param('id')); if (!cap) return c.json({ error: 'capability not found' }, 404);
      if (body.projectId && body.projectId !== cap.projectId) return c.json({ error: 'capability not found in the explicit project' }, 404);
      return c.json(reality.setRevision(cap.id, { revision: body.revision, environment: body.environment }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/reality/capabilities/:id/incident', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const cap = reality.get(c.req.param('id')); if (!cap) return c.json({ error: 'capability not found' }, 404);
      if (body.projectId && body.projectId !== cap.projectId) return c.json({ error: 'capability not found in the explicit project' }, 404);
      return c.json(reality.reportIncident(cap.id, { state: body.state, reason: body.reason }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/reality/capabilities/:id/clear-incident', (c) => {
    try { return c.json(reality.clearIncident(c.req.param('id'))); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/reality/capabilities/:id/proof', (c) => {
    const proof = reality.proof(c.req.param('id')); return proof ? c.json(proof) : c.json({ error: 'capability not found' }, 404);
  });
  app.get('/api/v1/reality/readiness', (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'projectId is required' }, 400);
    try { return c.json(reality.readiness({ projectId })); } catch (error) { return productError(c, error); }
  });
  // --- V5 Wave-2 Reality receipts (caller-supplied local run records) --------
  // Manual receipts only: the service never executes the command or verifies
  // the digest/excerpt. projectId is stripped before ingestion (the receipt
  // whitelist rejects unknown fields); the optional explicit project must
  // match the capability's project.
  app.post('/api/v1/reality/capabilities/:id/receipts', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const cap = reality.get(c.req.param('id')); if (!cap) return c.json({ error: 'capability not found' }, 404);
      const scoped = scopeErrorFor(c, cap, body, 'capability not found in the explicit project');
      if (scoped) return c.json({ error: scoped.error }, scoped.status);
      const receipt = body && typeof body === 'object' && !Array.isArray(body) ? { ...body } : body;
      if (receipt && typeof receipt === 'object' && !Array.isArray(receipt)) delete receipt.projectId;
      const result = reality.ingestReceipt(cap.id, receipt);
      return c.json(result, result.deduped ? 200 : 201);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/reality/capabilities/:id/receipts', (c) => {
    const cap = reality.get(c.req.param('id'));
    const projectId = c.req.query('projectId');
    if (!cap || (projectId !== undefined && cap.projectId !== projectId)) return c.json({ error: 'capability not found in the explicit project' }, 404);
    const rawIncident = c.req.query('incidentLinked');
    if (rawIncident !== undefined && !['', '0', '1', 'true', 'false'].includes(rawIncident)) return c.json({ error: 'incidentLinked must be 1/true or 0/false' }, 400);
    try {
      return c.json({ capabilityId: cap.id, receipts: reality.listReceipts(cap.id, {
        status: c.req.query('status') || null,
        incidentLinked: rawIncident === '1' || rawIncident === 'true',
      }) });
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/reality/receipts/:receiptId', (c) => {
    const receipt = reality.getReceipt(c.req.param('receiptId'));
    if (!receipt) return c.json({ error: 'receipt not found' }, 404);
    const projectId = c.req.query('projectId');
    if (projectId !== undefined) {
      const cap = reality.get(receipt.capabilityId);
      if (!cap || cap.projectId !== projectId) return c.json({ error: 'receipt not found in the explicit project' }, 404);
    }
    return c.json(receipt);
  });

  // --- V5.0 Prompt Autopilot (gap analysis and bounded corrective plans) -----
  app.post('/api/v1/autopilot/analyze', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(autopilot.analyze({ projectId: body.projectId ?? null, promptId: body.promptId ?? null, config: body.config ?? {} }), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/autopilot/runs', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ runs: autopilot.list({ projectId, promptId: c.req.query('promptId') ?? null, status: c.req.query('status') ?? null }) });
  });
  app.get('/api/v1/autopilot/runs/:id', (c) => { const r = autopilot.getRun(c.req.param('id')); return r ? c.json(r) : c.json({ error: 'autopilot run not found' }, 404); });
  app.get('/api/v1/autopilot/runs/:id/plan', (c) => { try { return c.json(autopilot.plan(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.patch('/api/v1/autopilot/gaps/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(autopilot.updateGap(c.req.param('id'), body)); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/autopilot/runs/:id/stop', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(autopilot.stopRun(c.req.param('id'), { reason: body.reason })); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/autopilot/summary', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json(autopilot.summary({ projectId }));
  });

  // --- V5 Wave-2 Prompt Autopilot execution ledger ---------------------------
  // authorizedBy is bound to the bootstrapped owner user id server-side; a
  // request-body actor/authorizedBy is ignored. Execution only queues bounded
  // read-only $0 plan prompts — nothing is executed, edited or verified here.
  app.post('/api/v1/autopilot/runs/:id/execute', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const run = autopilot.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'autopilot run not found' }, 404);
      const scoped = scopeErrorFor(c, run, body, 'autopilot run not found in the explicit project');
      if (scoped) return c.json({ error: scoped.error }, scoped.status);
      const execution = autopilot.executePlan(run.id, {
        authorizedBy: bootstrap.owner.id,
        authorizedGapIds: body?.authorizedGapIds,
        projectId: run.projectId ?? null,
        maxSteps: body?.maxSteps ?? null,
        dryRun: body?.dryRun ?? false,
        ...(body && Object.prototype.hasOwnProperty.call(body, 'maxSpendUsd') ? { maxSpendUsd: body.maxSpendUsd } : {}),
      });
      return c.json(execution, execution.dryRun ? 200 : 201);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/autopilot/runs/:id/executions', (c) => {
    try {
      const run = autopilot.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'autopilot run not found' }, 404);
      const scoped = scopeErrorFor(c, run, null, 'autopilot run not found in the explicit project');
      if (scoped) return c.json({ error: scoped.error }, scoped.status);
      const limit = boundedLimitQuery(c, 100);
      if (limit.error) return c.json({ error: limit.error }, limit.status);
      return c.json({ executions: autopilot.listExecutions({ runId: run.id, limit: limit.limit }) });
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/autopilot/runs/:id/steps', (c) => {
    try {
      const run = autopilot.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'autopilot run not found' }, 404);
      const scoped = scopeErrorFor(c, run, null, 'autopilot run not found in the explicit project');
      if (scoped) return c.json({ error: scoped.error }, scoped.status);
      const limit = boundedLimitQuery(c, 500);
      if (limit.error) return c.json({ error: limit.error }, limit.status);
      const outcome = optionalQueryValue(c, 'outcome');
      if (outcome !== null && !['queued', 'failed', 'cancelled', 'cancel_requested'].includes(outcome)) return c.json({ error: 'outcome must be queued, failed, cancelled or cancel_requested' }, 400);
      return c.json({ steps: autopilot.listSteps({
        runId: run.id, gapId: optionalQueryValue(c, 'gapId'), outcome, limit: limit.limit,
      }) });
    } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Session Handoff (portable context packages) ----------------------
  app.post('/api/v1/context-handoffs', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const input = c.get('authContext') ? { ...body, actor: ownerIdForRequest(c) } : body;
    try { return c.json(sessionHandoffs.create(input), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/context-handoffs', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ handoffs: contextHandoffListForRequest(c, { projectId, promptId: c.req.query('promptId') ?? null, status: c.req.query('status') ?? null }) });
  });
  app.get('/api/v1/context-handoffs/:id', (c) => {
    const h = sessionHandoffs.get(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!h || (projectId && h.projectId !== projectId)) return c.json({ error: 'handoff not found in the explicit project' }, 404);
    return c.json(h);
  });
  app.post('/api/v1/context-handoffs/:id/claim', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(sessionHandoffs.claim(c.req.param('id'), { agent: body.agent, provider: body.provider })); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/context-handoffs/:id/revoke', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(sessionHandoffs.revoke(c.req.param('id'), { reason: body.reason, actor: c.get('authContext') ? ownerIdForRequest(c) : (body.actor ?? 'owner') })); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/context-handoffs/:id/verify', (c) => { try { return c.json(sessionHandoffs.verify(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/context-handoffs/:id/events', (c) => { try { return c.json({ handoffId: c.req.param('id'), events: sessionHandoffs.events(c.req.param('id')) }); } catch (error) { return productError(c, error); } });

  // --- V5.0 Personal AI Memory -----------------------------------------------
  app.get('/api/v1/memory/resolve', (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'projectId is required' }, 400);
    try {
      // Non-owner sessions never receive the project_id IS NULL legacy
      // global_engineering rows (instance-owner-only); the instance owner and
      // the session-free legacy runtime keep the original SQL.
      const ctx = c.get('authContext') ?? null;
      const includeUnscoped = !ctx || authIsInstanceOwner(ctx);
      return c.json({ projectId, memories: memory.resolve({ projectId, includeUnscoped }) });
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/memory/summary', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json(memorySummaryForRequest(c, projectId));
  });
  // --- V5 Wave-2 memory export / import / lexical retrieve -------------------
  // Registered before /api/v1/memory/:id so 'export' and 'retrieve' are never
  // captured as memory ids. With auth configured the route gate scopes every
  // session read to its w58-readable projects; the legacy session-free runtime
  // keeps the original single-owner local trust fence. The export integrity
  // digest is unkeyed tamper-evidence, not a signature.
  app.get('/api/v1/memory/export', (c) => {
    try {
      const rawProject = c.req.query('projectId');
      let projectId = null;
      if (rawProject !== undefined) {
        if (rawProject.trim() === '') return c.json({ error: 'projectId must not be empty' }, 400);
        const scope = explicitProject(rawProject);
        if (scope.error) return c.json({ error: scope.error }, scope.status);
        projectId = scope.projectId;
      }
      const rawScope = c.req.query('scope');
      const scope = rawScope === undefined || rawScope === '' ? null : rawScope;
      const rawDeleted = c.req.query('includeDeleted');
      if (rawDeleted !== undefined && !['', '0', '1', 'true', 'false'].includes(rawDeleted)) return c.json({ error: 'includeDeleted must be 1/true or 0/false' }, 400);
      const includeDeleted = rawDeleted === '1' || rawDeleted === 'true';
      // V6.4 A05: every session export (explicit project or unscoped) is
      // restricted to the w58-readable projects in SQL before the export caps,
      // drops includeDeleted/revoked rows and recomputes the integrity digest
      // over exactly the returned payload.
      const bundle = memoryExportForRequest(c, { projectId, scope, includeDeleted });
      return c.json(bundle, 200, {
        'content-disposition': 'attachment; filename="shall-memory-export.json"',
        'cache-control': 'no-store',
      });
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/memory/import', async (c) => {
    try {
      const declaredLength = c.req.header('content-length');
      if (declaredLength !== undefined && Number(declaredLength) > memoryImportBodyLimit) return c.json({ error: `memory import body exceeds ${memoryImportBodyLimit} bytes` }, 413);
      const raw = await c.req.text();
      if (Buffer.byteLength(raw, 'utf8') > memoryImportBodyLimit) return c.json({ error: `memory import body exceeds ${memoryImportBodyLimit} bytes` }, 413);
      let body;
      try { body = raw === '' ? null : JSON.parse(raw); } catch { return c.json({ error: 'memory import body must be valid JSON' }, 400); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'memory import body must be a JSON object' }, 400);
      const wrapper = Object.prototype.hasOwnProperty.call(body, 'bundle');
      if (wrapper) {
        const unknown = Object.keys(body).filter((key) => !['bundle', 'projectIdMap', 'dryRun'].includes(key));
        if (unknown.length) return c.json({ error: `unknown memory import field: ${unknown[0]}` }, 400);
      }
      const input = wrapper ? body.bundle : body;
      const projectIdMap = wrapper && body.projectIdMap !== undefined ? body.projectIdMap : {};
      const dryRun = wrapper && body.dryRun !== undefined ? body.dryRun : false;
      // Destinations must exist in this single-owner runtime (the service also
      // validates every map target before writing anything).
      if (projectIdMap && typeof projectIdMap === 'object' && !Array.isArray(projectIdMap)) {
        for (const destination of Object.values(projectIdMap)) {
          if (typeof destination === 'string' && !db.prepare('SELECT id FROM projects WHERE id = ?').get(destination)) return c.json({ error: `projectIdMap destination project not found: ${destination}` }, 404);
        }
      }
      const result = memory.importBundle(input, { projectIdMap, dryRun });
      if (!result.dryRun) {
        // Runtime-owned audit: ids, counts and map only — never memory content.
        db.prepare('INSERT INTO audit_events (id, ts, user_id, project_id, action, payload_json) VALUES (?,?,?,?,?,?)').run(
          `memimp_${randomUUID().slice(0, 12)}`, new Date().toISOString(), bootstrap.owner.id, null, 'memory.import',
          JSON.stringify({
            dryRun: false, format: result.format, version: result.version, counts: result.counts,
            importedIds: result.imported.map((entry) => entry.id), skipped: result.skipped, projectIdMap,
          }),
        );
      }
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/memory/retrieve', (c) => {
    try {
      const rawProject = c.req.query('projectId');
      if (rawProject === undefined || rawProject.trim() === '') return c.json({ error: 'projectId is required' }, 400);
      const scope = explicitProject(rawProject);
      if (scope.error) return c.json({ error: scope.error }, scope.status);
      const rawLimit = c.req.query('limit');
      const limit = rawLimit === undefined || rawLimit === '' ? undefined : Number(rawLimit);
      // Lexical only: the service response carries mode 'lexical', semantic false.
      // A non-owner session excludes project_id IS NULL legacy global rows in
      // SQL before the lexical ranking/limit; owner session/legacy keep them.
      const ctx = c.get('authContext') ?? null;
      const includeUnscoped = !ctx || authIsInstanceOwner(ctx);
      return c.json(memory.retrieve({ projectId: scope.projectId, query: c.req.query('q') ?? '', limit, includeUnscoped }));
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/memory', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    const pinnedQ = c.req.query('pinned'); const pinned = pinnedQ === undefined ? null : pinnedQ === '1' || pinnedQ === 'true';
    return c.json({ memories: memoryListForRequest(c, { projectId, scope: c.req.query('scope') ?? null, status: c.req.query('status') ?? null, kind: c.req.query('kind') ?? null, pinned, includeDeleted: c.req.query('includeDeleted') === '1' }) });
  });
  app.post('/api/v1/memory', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(memory.create(memoryCreateInputForRequest(c, body)), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/memory/:id', (c) => {
    const m = memory.get(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!m || (projectId && m.projectId !== projectId)) return c.json({ error: 'memory not found in the explicit project' }, 404);
    return c.json(m);
  });
  app.patch('/api/v1/memory/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const m = memory.get(c.req.param('id'), { includeVersions: false }); if (!m) return c.json({ error: 'memory not found' }, 404);
      if (body.projectId && body.projectId !== m.projectId) return c.json({ error: 'memory not found in the explicit project' }, 404);
      const patch = { ...body }; delete patch.projectId; delete patch.actor;
      return c.json(memory.update(m.id, patch, { actor: memoryActorForRequest(c, body) }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/memory/:id/approve', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(memory.approve(c.req.param('id'), { actor: memoryActorForRequest(c, body), reason: body.reason })); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/memory/:id/reject', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(memory.reject(c.req.param('id'), { actor: memoryActorForRequest(c, body), reason: body.reason })); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/memory/:id/delete', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(memory.delete(c.req.param('id'), { actor: memoryActorForRequest(c, body) })); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/memory/:id/versions', (c) => { try { return c.json({ memoryId: c.req.param('id'), versions: memory.versions(c.req.param('id')) }); } catch (error) { return productError(c, error); } });

  // --- V5.0 Smart Spec Builder ------------------------------------------------
  app.get('/api/v1/specs', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ specs: specListForRequest(c, { projectId, status: c.req.query('status') ?? null }) });
  });
  app.post('/api/v1/specs', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(specs.create({ ...body, actor: specActorForRequest(c, body) }), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/specs/:id/export', (c) => { const format = (c.req.query('format') ?? 'md').toLowerCase(); const id = c.req.param('id'); try { if (format === 'html') { const spec = specs.get(id); if (!spec) return c.json({ error: 'spec not found' }, 404); return c.body(renderSpecReportHtml(spec, { brand }), 200, { 'content-type': 'text/html; charset=utf-8', 'content-disposition': `inline; filename="spec-${id.replace(/[^A-Za-z0-9_-]/g, '_')}.html"`, 'cache-control': 'no-store' }); } if (format !== 'md' && format !== 'markdown') return c.json({ error: 'supported export formats: md, html' }, 400); const md = specs.exportMarkdown(id); return c.body(md, 200, { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="spec-${id.replace(/[^A-Za-z0-9_-]/g, '_')}.md"`, 'cache-control': 'no-store' }); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/specs/:id', (c) => {
    const spec = specs.get(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!spec || (projectId && spec.projectId !== projectId)) return c.json({ error: 'spec not found in the explicit project' }, 404);
    return c.json(spec);
  });
  app.patch('/api/v1/specs/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const spec = specs.get(c.req.param('id')); if (!spec) return c.json({ error: 'spec not found' }, 404);
      if (body.projectId && body.projectId !== spec.projectId) return c.json({ error: 'spec not found in the explicit project' }, 404);
      const patch = { ...body }; delete patch.projectId;
      patch.actor = specActorForRequest(c, body);
      return c.json(specs.update(spec.id, patch));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/specs/:id/transition', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const spec = specs.get(c.req.param('id')); if (!spec) return c.json({ error: 'spec not found' }, 404);
      if (body.projectId && body.projectId !== spec.projectId) return c.json({ error: 'spec not found in the explicit project' }, 404);
      const actor = specActorForRequest(c, body);
      const transition = { ...body, actor };
      delete transition.approval;
      if (body && typeof body === 'object' && !Array.isArray(body) && body.to === 'APPROVE') {
        transition.approval = specApprovalForRequest(c, spec, actor);
      }
      return c.json(specs.transition(spec.id, transition));
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/specs/:id/versions', (c) => {
    const spec = specs.get(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!spec || (projectId && spec.projectId !== projectId)) return c.json({ error: 'spec not found in the explicit project' }, 404);
    return c.json({ specId: spec.id, versions: specs.versions(spec.id) });
  });
  app.post('/api/v1/specs/:id/mission', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const spec = specs.get(c.req.param('id')); if (!spec) return c.json({ error: 'spec not found' }, 404);
      if (body.projectId && body.projectId !== spec.projectId) return c.json({ error: 'spec not found in the explicit project' }, 404);
      return c.json(specs.createMission(spec.id, { actor: specActorForRequest(c, body) }), 201);
    } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Universal Context Graph -------------------------------------------
  app.get('/api/v1/context-graph/preview', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      return c.json(contextGraph.previewIndex({ projectId: scope.projectId, mode: c.req.query('mode') ?? undefined }));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/context-graph/index', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(contextGraph.index({ projectId: body.projectId, mode: body.mode })); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/context-graph/summary', (c) => {
    try { return c.json(contextGraph.summary({ projectId: c.req.query('projectId') })); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/context-graph/nodes', (c) => {
    try { return c.json({ projectId: c.req.query('projectId'), nodes: contextGraph.nodes({ projectId: c.req.query('projectId'), nodeType: c.req.query('nodeType') ?? null, query: c.req.query('q') ?? null, includeStale: c.req.query('includeStale') === '1' }) }); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/context-graph/nodes/:id', (c) => { const n = contextGraph.node(c.req.param('id')); return n ? c.json(n) : c.json({ error: 'node not found' }, 404); });
  app.get('/api/v1/context-graph/edges', (c) => {
    try { return c.json({ projectId: c.req.query('projectId'), edges: contextGraph.edges({ projectId: c.req.query('projectId'), fromNodeId: c.req.query('fromNodeId') ?? null, toNodeId: c.req.query('toNodeId') ?? null, relation: c.req.query('relation') ?? null, provenance: c.req.query('provenance') ?? null, includeStale: c.req.query('includeStale') === '1' }) }); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/context-graph/search', (c) => {
    try { return c.json(contextGraph.search({ projectId: c.req.query('projectId'), q: c.req.query('q') })); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/context-graph/links', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(contextGraph.link(body), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/context-graph/impact', (c) => {
    try { return c.json(contextGraph.impact({ projectId: c.req.query('projectId'), nodeId: c.req.query('nodeId'), depth: c.req.query('depth') ?? 2 })); } catch (error) { return productError(c, error); }
  });

  // --- V5.0 AI Challenger -----------------------------------------------------
  app.get('/api/v1/challenger/reviews', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ reviews: challenger.list({ projectId, status: c.req.query('status') ?? null }) });
  });
  app.post('/api/v1/challenger/reviews', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(challenger.create(body), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/challenger/reviews/:id', (c) => {
    const r = challenger.get(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!r || (projectId && r.projectId !== projectId)) return c.json({ error: 'challenge review not found in the explicit project' }, 404);
    return c.json(r);
  });
  app.patch('/api/v1/challenger/reviews/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const r = challenger.get(c.req.param('id')); if (!r) return c.json({ error: 'challenge review not found' }, 404);
      if (body.projectId && body.projectId !== r.projectId) return c.json({ error: 'challenge review not found in the explicit project' }, 404);
      const patch = { ...body }; delete patch.projectId;
      return c.json(challenger.update(r.id, patch));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/challenger/reviews/:id/points', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(challenger.addPoint(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/challenger/reviews/:id/submit', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(challenger.submit(c.req.param('id'), body)); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/challenger/reviews/:id/decide', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(challenger.decide(c.req.param('id'), body)); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/challenger/summary', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json(challenger.summary({ projectId }));
  });

  // --- V5.0 Startup Templates -------------------------------------------------
  app.get('/api/v1/templates', (c) => {
    const list = templates.list({ category: c.req.query('category') ?? null });
    const ctx = c.get('authContext') ?? null;
    if (!ctx) return c.json({ templates: list });
    // V6.4 A05 (migration 0066): built-ins stay shared; a custom template is
    // listed for its creator account and same-tenant org_owner/org_admin only.
    const ownership = new Map(db.prepare('SELECT id, builtin, account_id, tenant_id FROM startup_templates').all()
      .map((row) => [row.id, row]));
    return c.json({ templates: list.filter((template) => templateVisibleToSession(ctx, ownership.get(template.id) ?? null)) });
  });
  app.post('/api/v1/templates', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(templates.create(templateMutationInput(c, body)), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/templates/import', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(templates.importTemplate(templateMutationInput(c, body)), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/templates/:id', (c) => { const t = templates.get(c.req.param('id')); return t ? c.json(t) : c.json({ error: 'template not found' }, 404); });
  app.get('/api/v1/templates/:id/preview', (c) => { try { return c.json(templates.preview(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/templates/:id/export', (c) => { try { return c.json(templates.exportTemplate(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  // Deterministic starter file map: JSON preview + JSON attachment download.
  // Nothing is written to disk; the filename comes from the safe package slug.
  app.get('/api/v1/templates/:id/scaffold/export', (c) => {
    try {
      const payload = templates.exportScaffold(c.req.param('id'), { projectName: c.req.query('projectName') || undefined });
      c.header('content-disposition', `attachment; filename="${payload.packageName}.scaffold.json"`);
      return c.json(payload);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/templates/:id/scaffold', (c) => {
    try { return c.json(templates.scaffold(c.req.param('id'), { projectName: c.req.query('projectName') || undefined })); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/templates/:id/versions', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(templates.createVersion(c.req.param('id'), templateMutationInput(c, body)), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/templates/:id/duplicate', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(templates.duplicate(c.req.param('id'), templateMutationInput(c, body)), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/templates/:id/instantiate', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      // V6.2: instantiating a template creates a project, so the target workspace
      // must be named explicitly and be active — same rule as POST /projects.
      const input = explicitProjectWorkspaceInput(c, body);
      if (input.error) return workspaceError(c, input.error);
      const target = writableOwnerWorkspace(input.workspaceId, ownerIdForRequest(c));
      if (target.error) return workspaceError(c, target.error);
      const ctx = c.get('authContext') ?? null;
      // A session actor is the verified user id (instance owner keeps 'owner');
      // body.actor is ignored for a session and still honoured by the legacy
      // session-free runtime.
      const actor = ctx ? sessionActorForRequest(c) : (body.actor ?? 'owner');
      const result = templates.instantiate(c.req.param('id'), { name: body.name, kind: body.kind ?? 'greenfield', actor, workspaceId: target.workspace.id });
      workforce.setSetting('active_project', { id: result.project.id });
      return c.json(result, 201);
    } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Intelligent Model Evolution ---------------------------------------
  app.get('/api/v1/model-evolution/reviews', (c) => c.json({ reviews: modelEvolutionReviewsForRequest(c, { taskCategory: c.req.query('taskCategory') ?? null, status: c.req.query('status') ?? null }) }));
  app.post('/api/v1/model-evolution/reviews', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      // Auth session: ignore any body createdBy; attribute the review to the
      // verified principal (instance owner keeps the legacy 'owner' sentinel).
      const input = c.get('authContext') ? { ...body, createdBy: sessionActorForRequest(c) } : body;
      return c.json(modelEvolution.createReview(input), 201);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/model-evolution/reviews/:id', (c) => { const r = modelEvolution.getReview(c.req.param('id')); return r ? c.json(r) : c.json({ error: 'model evolution review not found' }, 404); });
  app.post('/api/v1/model-evolution/reviews/:id/measurements', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(modelEvolution.recordMeasurement(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/model-evolution/reviews/:id/evaluate', (c) => { try { return c.json(modelEvolution.evaluate(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/model-evolution/reviews/:id/promote', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const scope = eventScopeForRequest(c, body);
      if (!scope.ok) return authGateDeny(c, 400, 'authz/invalid-request', scope.error);
      const actor = c.get('authContext') ? sessionActorForRequest(c) : (body.actor ?? 'owner');
      const before = eventRowIdCeiling('model_promotion_events');
      const result = modelEvolution.promote(c.req.param('id'), { actor });
      stampModelPromotionEvents(c, before, scope);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/model-evolution/champions', (c) => c.json({ champions: modelEvolutionChampionsForRequest(c) }));
  app.post('/api/v1/model-evolution/champions/:category/rollback', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const scope = eventScopeForRequest(c, body);
      if (!scope.ok) return authGateDeny(c, 400, 'authz/invalid-request', scope.error);
      const actor = c.get('authContext') ? sessionActorForRequest(c) : (body.actor ?? 'owner');
      const before = eventRowIdCeiling('model_promotion_events');
      const result = modelEvolution.rollback(c.req.param('category'), { actor, reason: body.reason });
      stampModelPromotionEvents(c, before, scope);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/model-evolution/events', (c) => c.json({ events: modelEvolutionEventsForRequest(c, { taskCategory: c.req.query('taskCategory') ?? null }) }));
  app.get('/api/v1/model-evolution/summary', (c) => c.json(modelEvolutionSummaryForRequest(c)));

  // --- V6.3 Diagnose Shall — read-only runtime diagnostics --------------------
  // Collects only facts this runtime can actually observe: its trusted config
  // identity, CLI PID metadata/lock (read-only), its own process, the active
  // loopback port, the local /api/v1/health identity and SQLite readiness.
  // It never writes files, signals processes, repairs or restarts anything.
  // Bundle, startup-login, crash-recovery and other-runtime inventories are
  // deliberately absent so the evaluator reports them as Untested.
  async function collectRuntimeDiagnosticsSnapshot(requestUrl) {
    const capturedAt = new Date().toISOString();
    const env = process.env;
    const healthBody = runtimeHealthIdentity();
    let requestInfo = null;
    try {
      const request = new URL(requestUrl);
      const hostname = request.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      if (diagnosticsLoopbackHost(hostname)) {
        requestInfo = {
          protocol: request.protocol,
          host: request.host,
          explicitPort: request.port ? Number(request.port) : null,
        };
      }
    } catch { /* no request origin: request-derived facts stay untested */ }

    let repoRoot = SOURCE_ROOT;
    try { repoRoot = realpathSync(SOURCE_ROOT); } catch { /* keep the resolved source root */ }
    const entry = join(repoRoot, RUNTIME_ENTRY_RELATIVE);
    const runtimeHost = diagnosticsRuntimeHost(env.SHALL_HOST);
    const paths = resolveRuntimePaths(env);
    // The operations CLI records its PID/lock under its own state root. A
    // default CLI start passes SHALL_DATA_DIR to the child, so resolving only
    // this child env would look one `data/` level too deep. Prefer this env's
    // paths, then fall back to the parent-style state root when metadata exists.
    let statePaths = paths;
    let pidInfo = { exists: false };
    if (env.SHALL_DATA_DIR) {
      const parentPaths = resolveRuntimePaths({ ...env, SHALL_DATA_DIR: undefined });
      const parentPid = readRuntimePidFile(parentPaths.pidFile);
      const parentIsThisProcess = parentPid.exists && !parentPid.error && parentPid.metadata && Number(parentPid.metadata.pid) === process.pid;
      if (parentIsThisProcess && (!existsSync(paths.pidFile) || paths.pidFile === parentPaths.pidFile)) {
        statePaths = parentPaths;
        pidInfo = parentPid;
      }
    }

    // PID metadata written by the operations CLI — read only, never created.
    let metadata = { exists: false };
    try {
      if (!pidInfo.exists) pidInfo = readRuntimePidFile(statePaths.pidFile);
      if (!pidInfo.exists) metadata = { exists: false };
      else if (pidInfo.error || !pidInfo.metadata) metadata = { exists: true, valid: false };
      else {
        const meta = pidInfo.metadata;
        metadata = {
          exists: true, valid: true, pid: meta.pid, state: meta.state, host: meta.host,
          repoRoot: meta.repoRoot, entry: meta.entry, requestedPort: meta.requestedPort, startedAt: meta.startedAt,
        };
        if (Number.isInteger(meta.port)) metadata.port = meta.port;
      }
    } catch { metadata = { exists: false }; }

    // The active port comes from the loopback request origin that reached this
    // process (a Host header is only trusted for a loopback hostname), falling
    // back to the CLI's actual bound port only when it belongs to this PID.
    let activePort = requestInfo?.explicitPort ?? null;
    if (activePort === null && metadata.valid === true && metadata.pid === process.pid && Number.isInteger(metadata.port)) {
      activePort = metadata.port;
    }

    const expectedProfile = { id: basename(runtimeDataDir), host: runtimeHost };
    const profileObservation = { id: basename(runtimeDataDir), host: runtimeHost, dataDir: runtimeDataDir };
    if (activePort !== null) {
      expectedProfile.port = activePort;
      profileObservation.port = activePort;
    }

    const databaseAbsolute = databasePath === ':memory:' ? null : resolve(databasePath);
    let databaseObservation = null;
    if (databaseAbsolute !== null) {
      let exists = false;
      try { exists = existsSync(databaseAbsolute); } catch { exists = false; }
      const observation = { path: databaseAbsolute, exists };
      if (exists) {
        try { accessSync(databaseAbsolute, constants.R_OK); observation.readable = true; } catch { observation.readable = false; }
      }
      try {
        const integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check;
        if (typeof integrity === 'string') observation.integrity = integrity;
      } catch { /* leave unobserved → Untested, never a guessed ok */ }
      try { observation.readiness = readDatabaseReadiness(); } catch { /* leave unobserved */ }
      databaseObservation = observation;
    }

    const observed = {
      runtime: {
        metadata,
        process: { pid: process.pid, alive: true, argv: [...process.argv] },
        profile: profileObservation,
        lock: readRuntimeLockObservation(statePaths.lockFile),
      },
      version: {
        runtime: healthBody.version,
        ...(APP_PACKAGE_VERSION ? { packageVersion: APP_PACKAGE_VERSION } : {}),
      },
      node: { version: process.version },
    };
    if (databaseObservation) observed.database = databaseObservation;

    // OS listener ownership for the active loopback port. lsof is read-only;
    // if it is unavailable the port check remains Untested.
    if (activePort !== null && Number.isInteger(activePort) && activePort >= 1 && activePort <= 65535) {
      const listeners = observePortListeners(activePort);
      if (listeners && listeners.length > 0) {
        observed.port = { host: runtimeHost, port: activePort, availability: 'in_use', listeners };
      }
    }

    // A real loopback GET /api/v1/health (no redirects, whitelisted fields only).
    let healthUrl = null;
    if (requestInfo && requestInfo.explicitPort !== null) healthUrl = `${requestInfo.protocol}//${requestInfo.host}/api/v1/health`;
    else if (activePort !== null && diagnosticsLoopbackHost(runtimeHost)) healthUrl = `http://${hostForUrl(runtimeHost)}:${activePort}/api/v1/health`;
    if (healthUrl) observed.endpoint = await probeRuntimeHealth(healthUrl);

    const expected = {
      appName: brand.appName,
      runtimeVersion: SHALL_RUNTIME_VERSION,
      repoRoot,
      entry,
      dataDir: runtimeDataDir,
      profile: expectedProfile,
      expectRunning: true,
      node: { minimum: '22.5.0', executable: process.execPath },
    };
    if (databaseAbsolute !== null) expected.database = { path: databaseAbsolute, minimumMigrations: 1 };

    return { schemaVersion: RUNTIME_DIAGNOSTICS_SCHEMA_VERSION, capturedAt, expected, observed };
  }

  // --- V6.4 O01 offline outbox: auth-gated host routes -------------------------
  // The durable service above is the runtime.offlineOutbox on the canonical
  // store. These routes only enqueue / reconcile `prompt.create`; delivery calls
  // the existing in-process POST /api/v1/prompts route (same validation,
  // session/scope authorization, commandId idempotency and scheduler.kick()).
  // Nothing here proxies arbitrary HTTP or accepts a client-supplied actor.
  //
  // Isolation model: with auth configured the instance owner keeps the main-
  // store service (runtime.offlineOutbox, the pre-auth legacy queue); every
  // other signed-in account gets its own durable SQLite file under
  // <dataDir>/outbox-accounts with the same module/schema. That keeps a
  // per-request flush from touching another account's queue. Every scope and
  // stored entry is still re-authorized against w58 on each call.
  const outboxAccountSlots = new Map();
  const outboxServiceForAccount = (ctx) => {
    if (!authRouteGateEnabled || !ctx || authIsInstanceOwner(ctx)) return offlineOutbox;
    const accountId = typeof ctx.principal?.accountId === 'string' ? ctx.principal.accountId : '';
    if (!accountId) return null;
    let slot = outboxAccountSlots.get(accountId);
    if (!slot) {
      const dir = join(runtimeDataDir, 'outbox-accounts');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${createHash('sha256').update(accountId).digest('hex').slice(0, 32)}.sqlite`);
      const accountDb = openStore(file);
      slot = {
        service: new OfflineOutboxService(accountDb, typeof outboxNow === 'function' ? { now: outboxNow } : {}),
        db: accountDb,
      };
      outboxAccountSlots.set(accountId, slot);
    }
    return slot.service;
  };
  const outboxServiceForRequest = (c) => outboxServiceForAccount(c.get('authContext') ?? null);
  const closeOfflineOutboxes = () => {
    for (const slot of outboxAccountSlots.values()) { try { slot.db.close(); } catch { /* already closed */ } }
    outboxAccountSlots.clear();
  };

  const OUTBOX_HTTP_STATUS = Object.freeze({
    'outbox/invalid-input': 400, 'outbox/invalid-command-id': 400, 'outbox/invalid-scope': 400,
    'outbox/invalid-payload': 400, 'outbox/payload-too-large': 413, 'outbox/secret-rejected': 400,
    'outbox/invalid-attachments': 400, 'outbox/command-id-conflict': 409, 'outbox/invalid-transition': 409,
    'outbox/not-found': 404, 'outbox/not-resolvable': 409, 'outbox/already-resolved': 409,
    'outbox/invalid-resolution': 400, 'outbox/invalid-pause-reason': 400, 'outbox/invalid-time': 400,
    'outbox/invalid-upload-progress': 400, 'outbox/attachment-not-found': 404,
    'outbox/attachment-already-complete': 409, 'outbox/attachment-progress-regression': 409,
    'outbox/attachment-incomplete': 400, 'outbox/attachment-checksum-mismatch': 400,
    'outbox/entry-not-pending': 409, 'outbox/auth-required': 403, 'outbox/invalid-retry-policy': 400,
    'outbox/invalid-options': 400, 'outbox/invalid-store': 500, 'outbox/invalid-clock': 500,
    'outbox/invalid-executor': 400, 'outbox/corrupt-gate': 500, 'outbox/internal-error': 500,
  });
  const outboxNoStore = (c, payload, status = 200) => {
    c.header('cache-control', 'no-store');
    return c.json(payload, status);
  };
  const outboxRoute = (handler) => async (c) => {
    try { return await handler(c); }
    catch (error) {
      if (!(error instanceof OutboxError)) throw error;
      const status = OUTBOX_HTTP_STATUS[error.code] ?? (String(error.code).startsWith('outbox/') ? 400 : 500);
      // Details from the library carry only JSON paths / ids — never payload text.
      const details = error.details && typeof error.details === 'object' && !Array.isArray(error.details) ? error.details : null;
      return outboxNoStore(c, {
        error: error.message, code: error.code,
        ...(details && Object.keys(details).length ? { details } : {}),
      }, status);
    }
  };

  const OUTBOX_JSON_BODY_LIMIT = 512 * 1024;
  const readOutboxJson = async (c) => {
    const declared = Number(c.req.header('content-length'));
    if (Number.isFinite(declared) && declared > OUTBOX_JSON_BODY_LIMIT) return { ok: false, tooLarge: true };
    let raw;
    try { raw = await c.req.text(); } catch { return { ok: false }; }
    if (typeof raw !== 'string') return { ok: false };
    if (raw.length > OUTBOX_JSON_BODY_LIMIT) return { ok: false, tooLarge: true };
    if (raw.trim() === '') return { ok: true, body: {} };
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return { ok: false }; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
    return { ok: true, body: parsed };
  };
  const outboxBadBody = (c, parsed) => parsed.tooLarge
    ? authGateDeny(c, 413, 'outbox/body-too-large', 'outbox request body is too large')
    : authGateDeny(c, 400, 'outbox/invalid-input', 'outbox request body must be a JSON object');

  // Scope authorization is re-derived from the live DB-derived principal on
  // every call (auth-configured mode); legacy unconfigured local mode has no
  // session and keeps the bootstrap-owner behaviour of every other route.
  const outboxScopeCheck = (c, ctx, scopeType, scopeId, action = 'write') => {
    if (!ctx) return null;
    if (authIsInstanceOwner(ctx)) return null;
    if (scopeType !== 'project' && scopeType !== 'conversation') {
      return authGateDeny(c, 400, 'outbox/invalid-scope', 'scopeType must be project or conversation');
    }
    return authzRequire(c, ctx, { type: scopeType, id: scopeId, action });
  };
  const outboxEntryCheck = (c, entry, action = 'write') =>
    outboxScopeCheck(c, c.get('authContext') ?? null, entry.scopeType, entry.scopeId, action);
  const outboxVisibility = (ctx, action = 'read') => {
    if (!ctx || authIsInstanceOwner(ctx)) return null;
    return {
      projects: new Set(authzAccessibleIds(ctx, 'project', action)),
      conversations: new Set(authzAccessibleIds(ctx, 'conversation', action)),
    };
  };
  const outboxEntryVisible = (policy, entry) => !policy
    || (entry.scopeType === 'project' ? policy.projects.has(entry.scopeId) : policy.conversations.has(entry.scopeId));
  const outboxVisibleEntries = (service, policy, { state, scopeType, scopeId, order, limit, offset }) => {
    if (!policy) return service.list({ state, scopeType, scopeId, order, limit, offset });
    const visible = [];
    let cursor = 0;
    while (visible.length < offset + limit) {
      const page = service.list({ state, scopeType, scopeId, order, limit: OUTBOX_MAX_LIST_LIMIT, offset: cursor });
      if (!page.length) break;
      for (const entry of page) if (outboxEntryVisible(policy, entry)) visible.push(entry);
      cursor += page.length;
      if (page.length < OUTBOX_MAX_LIST_LIMIT) break;
      if (cursor > 100_000) break; // defensive bound; never unbounded paging
    }
    return visible.slice(offset, offset + limit);
  };
  const outboxVisibleCounts = (service, policy) => {
    if (!policy) return service.counts();
    const counts = { pending: 0, inflight: 0, acked: 0, failed: 0, conflict: 0, total: 0 };
    let cursor = 0;
    for (;;) {
      const page = service.list({ limit: OUTBOX_MAX_LIST_LIMIT, offset: cursor, order: 'asc' });
      for (const entry of page) {
        if (!outboxEntryVisible(policy, entry)) continue;
        counts[entry.state] = (counts[entry.state] ?? 0) + 1;
        counts.total += 1;
      }
      cursor += page.length;
      if (page.length < OUTBOX_MAX_LIST_LIMIT) break;
      if (cursor > 100_000) break;
    }
    return counts;
  };
  const outboxVisibleConflicts = (service, policy, limit = 100) => {
    if (!policy) return service.conflicts({ limit });
    const found = [];
    let cursor = 0;
    while (found.length < limit) {
      const page = service.list({ state: 'conflict', limit: OUTBOX_MAX_LIST_LIMIT, offset: cursor, order: 'asc' });
      if (!page.length) break;
      for (const entry of page) if (outboxEntryVisible(policy, entry)) found.push(entry);
      cursor += page.length;
      if (page.length < OUTBOX_MAX_LIST_LIMIT) break;
      if (cursor > 100_000) break;
    }
    return found.slice(0, limit);
  };
  const outboxVisibleCommandIds = (service, policy) => {
    const ids = new Set();
    if (!policy) return ids;
    let cursor = 0;
    for (;;) {
      const page = service.list({ limit: OUTBOX_MAX_LIST_LIMIT, offset: cursor, order: 'asc' });
      for (const entry of page) if (outboxEntryVisible(policy, entry)) ids.add(entry.commandId);
      cursor += page.length;
      if (page.length < OUTBOX_MAX_LIST_LIMIT) break;
      if (cursor > 100_000) break;
    }
    return ids;
  };

  const outboxSafeCode = (value, fallback) => {
    const text = typeof value === 'string' ? value.trim() : '';
    return /^[A-Za-z0-9_.:/-]{1,80}$/.test(text) ? text : fallback;
  };
  const outboxRetryAfterMs = (res) => {
    const raw = res.headers?.get?.('retry-after');
    if (!raw) return undefined;
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(Math.round(seconds * 1000), 60_000);
    const at = Date.parse(raw);
    if (Number.isFinite(at)) return Math.max(0, Math.min(at - Date.now(), 60_000));
    return undefined;
  };

  // The ONLY action the outbox can execute: the existing prompt-creation route
  // in-process, with the caller's own session cookie (never a new identity and
  // never an outbound network call). Same commandId => same server dedupe row.
  const createOutboxPromptExecutor = (c) => {
    const cookie = c.req.header('cookie');
    const authorization = c.req.header('authorization');
    const apiToken = c.req.header('x-shall-token');
    const callPromptRoute = (entry) => {
      const payload = entry.payload && typeof entry.payload === 'object' && !Array.isArray(entry.payload) ? entry.payload : {};
      const projectId = entry.scopeType === 'project' ? entry.scopeId : payload.projectId;
      const body = { ...payload, projectId, commandId: entry.commandId };
      const headers = { 'content-type': 'application/json' };
      if (cookie) headers.cookie = cookie;
      if (authorization) headers.authorization = authorization;
      if (apiToken) headers['x-shall-token'] = apiToken;
      return app.request('http://localhost/api/v1/prompts', {
        method: 'POST', headers, body: JSON.stringify(body),
      });
    };
    return {
      async execute(entry) {
        if (entry.kind !== 'prompt.create') return { status: 'failed', error: { code: 'unsupported_kind' } };
        const res = await callPromptRoute(entry);
        const data = await res.json().catch(() => null);
        const code = outboxSafeCode(data?.code, `http_${res.status}`);
        if (res.status === 200 || res.status === 201) {
          return {
            status: 'acked',
            result: {
              id: data?.id ?? null, position: data?.position ?? null,
              idempotent: data?.idempotent === true, status: data?.status ?? null,
            },
          };
        }
        if (res.status === 409) {
          // The outbox keeps its own conflict taxonomy: the prompt-create
          // commandId text conflict (queue/command-conflict) is surfaced as
          // the outbox-level command_conflict its resolve UI pins.
          const conflictCode = data?.code === 'queue/command-conflict'
            ? 'command_conflict'
            : outboxSafeCode(data?.code, 'command_conflict');
          return {
            status: 'conflict',
            conflict: {
              code: conflictCode,
              message: 'The server already has a different request for this commandId.',
            },
          };
        }
        if (res.status === 401 || res.status === 423) return { status: 'paused', reason: 'session_expired', error: { code } };
        if (res.status === 403) {
          return {
            status: 'paused',
            reason: /revok|suspend|disabled/i.test(String(data?.code ?? '')) ? 'revoked' : 'auth_required',
            error: { code },
          };
        }
        if (res.status === 429 || res.status >= 500) {
          return { status: 'retry', error: { code }, retryAfterMs: outboxRetryAfterMs(res) };
        }
        if (res.status >= 400) return { status: 'failed', error: { code } };
        return { status: 'pending' };
      },
      async queryStatus(entry) {
        if (entry.kind !== 'prompt.create') return { status: 'not_found' };
        const payload = entry.payload && typeof entry.payload === 'object' ? entry.payload : {};
        const projectId = entry.scopeType === 'project' ? entry.scopeId : String(payload.projectId ?? '');
        if (!projectId) return { status: 'not_found' };
        const row = db.prepare(`SELECT id, position, prompt_text, status FROM prompt_runs
          WHERE project_id = ? AND json_extract(COALESCE(metadata_json, '{}'), '$.commandId') = ?
          ORDER BY rowid DESC LIMIT 1`).get(projectId, entry.commandId);
        if (!row) return { status: 'not_found' };
        if (row.prompt_text !== String(payload.promptText ?? '')) {
          return {
            status: 'conflict',
            conflict: { code: 'command_conflict', message: 'The server already accepted this commandId with a different prompt.' },
          };
        }
        return { status: 'acked', result: { id: row.id, position: row.position, status: row.status, idempotent: true } };
      },
    };
  };

  app.get('/api/v1/outbox', outboxRoute((c) => {
    const service = outboxServiceForRequest(c);
    if (!service) return authGateDeny(c, 401, 'auth/not-signed-in', 'not signed in');
    const ctx = c.get('authContext') ?? null;
    const state = c.req.query('state');
    if (state !== undefined && state !== '' && !OUTBOX_STATES.includes(state)) {
      return authGateDeny(c, 400, 'outbox/invalid-input', `state must be one of ${OUTBOX_STATES.join(', ')}`);
    }
    const scopeType = c.req.query('scopeType');
    if (scopeType !== undefined && scopeType !== '' && !OUTBOX_SCOPE_TYPES.includes(scopeType)) {
      return authGateDeny(c, 400, 'outbox/invalid-scope', `scopeType must be one of ${OUTBOX_SCOPE_TYPES.join(', ')}`);
    }
    const scopeId = c.req.query('scopeId');
    if (scopeType !== undefined && scopeType !== '' && (typeof scopeId !== 'string' || !scopeId.trim() || scopeId.length > 200)) {
      return authGateDeny(c, 400, 'outbox/invalid-scope', 'scopeId is required when scopeType is given');
    }
    const rawLimit = c.req.query('limit'); const rawOffset = c.req.query('offset'); const rawOrder = c.req.query('order');
    const limit = rawLimit === undefined || rawLimit === '' ? 100 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > OUTBOX_MAX_LIST_LIMIT) {
      return authGateDeny(c, 400, 'outbox/invalid-input', `limit must be an integer between 1 and ${OUTBOX_MAX_LIST_LIMIT}`);
    }
    const offset = rawOffset === undefined || rawOffset === '' ? 0 : Number(rawOffset);
    if (!Number.isSafeInteger(offset) || offset < 0) return authGateDeny(c, 400, 'outbox/invalid-input', 'offset must be a non-negative integer');
    const order = rawOrder === undefined || rawOrder === '' ? 'asc' : String(rawOrder).toLowerCase();
    if (order !== 'asc' && order !== 'desc') return authGateDeny(c, 400, 'outbox/invalid-input', "order must be 'asc' or 'desc'");
    const policy = outboxVisibility(ctx, 'read');
    const counts = outboxVisibleCounts(service, policy);
    const entries = outboxVisibleEntries(service, policy, {
      state: state === '' ? undefined : state, scopeType: scopeType === '' ? undefined : scopeType,
      scopeId: scopeId === '' ? undefined : scopeId, order, limit, offset,
    });
    const gate = service.gate();
    return outboxNoStore(c, {
      entries, counts, total: counts.total,
      conflicts: outboxVisibleConflicts(service, policy, 100),
      gate, paused: gate.paused,
      limit, offset, order,
      limits: { maxListLimit: OUTBOX_MAX_LIST_LIMIT, defaultListLimit: 100, maxFlushLimit: 200 },
    });
  }));

  app.get('/api/v1/outbox/events', outboxRoute((c) => {
    const service = outboxServiceForRequest(c);
    if (!service) return authGateDeny(c, 401, 'auth/not-signed-in', 'not signed in');
    const ctx = c.get('authContext') ?? null;
    const rawLimit = c.req.query('limit');
    const limit = rawLimit === undefined || rawLimit === '' ? 200 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > OUTBOX_MAX_LIST_LIMIT) {
      return authGateDeny(c, 400, 'outbox/invalid-input', `limit must be an integer between 1 and ${OUTBOX_MAX_LIST_LIMIT}`);
    }
    const commandId = c.req.query('commandId');
    if (commandId !== undefined && commandId !== '') {
      const entry = service.get(commandId);
      if (entry) {
        const denied = outboxEntryCheck(c, entry, 'read');
        if (denied) return denied;
      }
      return outboxNoStore(c, { events: service.events({ commandId, limit }), limit });
    }
    const policy = outboxVisibility(ctx, 'read');
    if (!policy) return outboxNoStore(c, { events: service.events({ limit }), limit });
    const allowed = outboxVisibleCommandIds(service, policy);
    const events = service.events({ limit: OUTBOX_MAX_LIST_LIMIT })
      .filter((event) => event.commandId === null || allowed.has(event.commandId))
      .slice(0, limit);
    return outboxNoStore(c, { events, limit });
  }));

  app.post('/api/v1/outbox', outboxRoute(async (c) => {
    const service = outboxServiceForRequest(c);
    if (!service) return authGateDeny(c, 401, 'auth/not-signed-in', 'not signed in');
    const parsed = await readOutboxJson(c);
    if (!parsed.ok) return outboxBadBody(c, parsed);
    const body = parsed.body;
    const allowed = new Set(['commandId', 'kind', 'scopeType', 'scopeId', 'payload', 'attachments', 'maxAttempts']);
    for (const key of Object.keys(body)) {
      if (!allowed.has(key)) return authGateDeny(c, 400, 'outbox/invalid-input', `unexpected field: ${key}`);
    }
    if (body.kind !== 'prompt.create') {
      return authGateDeny(c, 400, 'outbox/unsupported-kind', "this runtime only accepts outbox kind 'prompt.create'");
    }
    const ctx = c.get('authContext') ?? null;
    const scopeType = body.scopeType;
    if (!OUTBOX_SCOPE_TYPES.includes(scopeType)) {
      return authGateDeny(c, 400, 'outbox/invalid-scope', `scopeType must be one of ${OUTBOX_SCOPE_TYPES.join(', ')}`);
    }
    if (typeof body.scopeId !== 'string' || !body.scopeId.trim() || body.scopeId.length > 200) {
      return authGateDeny(c, 400, 'outbox/invalid-scope', 'scopeId must be 1-200 characters');
    }
    if (typeof body.commandId !== 'string' || !body.commandId.trim() || body.commandId.length > 160) {
      return authGateDeny(c, 400, 'outbox/invalid-command-id', 'commandId must be a non-empty string of at most 160 characters');
    }
    if (!body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload)) {
      return authGateDeny(c, 400, 'outbox/invalid-payload', 'payload must be a JSON object');
    }
    if (typeof body.payload.promptText !== 'string' || !body.payload.promptText.trim()) {
      return authGateDeny(c, 400, 'outbox/invalid-input', 'payload.promptText is required');
    }
    let projectId;
    if (scopeType === 'project') {
      projectId = body.scopeId;
      if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) {
        return authGateDeny(c, 404, 'outbox/not-found', 'project not found');
      }
    } else {
      const conversationRow = db.prepare('SELECT id, project_id FROM conversations WHERE id = ?').get(body.scopeId);
      if (!conversationRow || !conversationRow.project_id) return authGateDeny(c, 404, 'outbox/not-found', 'conversation not found');
      projectId = conversationRow.project_id;
    }
    const scopeDenied = outboxScopeCheck(c, ctx, scopeType, body.scopeId, 'write');
    if (scopeDenied) return scopeDenied;
    if (scopeType === 'conversation') {
      const projectDenied = outboxScopeCheck(c, ctx, 'project', projectId, 'write');
      if (projectDenied) return projectDenied;
    }
    if (body.payload.projectId !== undefined && body.payload.projectId !== null && body.payload.projectId !== projectId) {
      return authGateDeny(c, 400, 'outbox/scope-mismatch', 'payload.projectId must match the scope project');
    }
    if (body.payload.commandId !== undefined && body.payload.commandId !== null && body.payload.commandId !== body.commandId) {
      return authGateDeny(c, 400, 'outbox/invalid-input', 'payload.commandId must equal commandId');
    }
    // The project and commandId are derived from the authorized scope/param,
    // never trusted from the payload. Secret-like keys/values are rejected by
    // the service's canonical JSON validation (outbox/secret-rejected).
    const payload = { ...body.payload, projectId, commandId: body.commandId };
    const result = service.enqueue({
      commandId: body.commandId, kind: body.kind, scopeType, scopeId: body.scopeId,
      payload, attachments: body.attachments, maxAttempts: body.maxAttempts,
    });
    return outboxNoStore(c, { entry: result.entry, duplicate: result.duplicate }, result.duplicate ? 200 : 201);
  }));

  app.post('/api/v1/outbox/flush', outboxRoute(async (c) => {
    const service = outboxServiceForRequest(c);
    if (!service) return authGateDeny(c, 401, 'auth/not-signed-in', 'not signed in');
    const parsed = await readOutboxJson(c);
    if (!parsed.ok) return outboxBadBody(c, parsed);
    const rawLimit = parsed.body.limit;
    const limit = rawLimit === undefined ? 50 : rawLimit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      return authGateDeny(c, 400, 'outbox/invalid-input', 'limit must be an integer between 1 and 200');
    }
    const flushed = await service.flush({ executor: createOutboxPromptExecutor(c), limit });
    return outboxNoStore(c, { ...flushed, gate: service.gate() });
  }));

  const outboxResume = (c, service, body) => {
    const gate = service.gate();
    if (!gate.paused) return outboxNoStore(c, { resumed: false, gate });
    let authVerified = false;
    if (OUTBOX_AUTH_PAUSE_REASONS.includes(gate.reason)) {
      if (authRouteGateEnabled) {
        // NEVER trust a client `authVerified` field while auth is configured.
        // The middleware already resolved a live first-party session from the
        // DB; re-resolve the cookie token here as the explicit proof.
        const ctx = c.get('authContext') ?? null;
        const token = getCookie(c, AUTH_SESSION_COOKIE);
        authVerified = Boolean(ctx?.kind === 'session' && ctx.session && ctx.principal && token);
        if (authVerified) {
          try { principalAuthz.resolveSession(token); } catch { authVerified = false; }
        }
        if (!authVerified) {
          return authGateDeny(c, 403, 'outbox/auth-required',
            'outbox is paused for an authentication reason; a live verified session is required to resume it');
        }
      } else {
        // Legacy local mode (no auth configured): the local operator explicitly
        // confirms the session was revalidated, mirroring the module contract.
        authVerified = body?.authVerified === true;
      }
    }
    const result = service.resume({ authVerified });
    return outboxNoStore(c, { resumed: result.resumed, gate: result.gate });
  };

  app.post('/api/v1/outbox/pause', outboxRoute(async (c) => {
    const service = outboxServiceForRequest(c);
    if (!service) return authGateDeny(c, 401, 'auth/not-signed-in', 'not signed in');
    const parsed = await readOutboxJson(c);
    if (!parsed.ok) return outboxBadBody(c, parsed);
    const reason = parsed.body.reason === undefined ? 'manual' : parsed.body.reason;
    if (!OUTBOX_PAUSE_REASONS.includes(reason)) {
      return authGateDeny(c, 400, 'outbox/invalid-pause-reason', `pause reason must be one of ${OUTBOX_PAUSE_REASONS.join(', ')}`);
    }
    return outboxNoStore(c, { gate: service.pause(reason) });
  }));

  app.post('/api/v1/outbox/resume', outboxRoute(async (c) => {
    const service = outboxServiceForRequest(c);
    if (!service) return authGateDeny(c, 401, 'auth/not-signed-in', 'not signed in');
    const parsed = await readOutboxJson(c);
    if (!parsed.ok) return outboxBadBody(c, parsed);
    return outboxResume(c, service, parsed.body);
  }));

  app.post('/api/v1/outbox/gate', outboxRoute(async (c) => {
    const service = outboxServiceForRequest(c);
    if (!service) return authGateDeny(c, 401, 'auth/not-signed-in', 'not signed in');
    const parsed = await readOutboxJson(c);
    if (!parsed.ok) return outboxBadBody(c, parsed);
    const body = parsed.body;
    if (typeof body.paused !== 'boolean') {
      return authGateDeny(c, 400, 'outbox/invalid-input', 'paused must be a boolean');
    }
    if (body.paused === true) {
      const reason = body.reason === undefined ? 'manual' : body.reason;
      if (!OUTBOX_PAUSE_REASONS.includes(reason)) {
        return authGateDeny(c, 400, 'outbox/invalid-pause-reason', `pause reason must be one of ${OUTBOX_PAUSE_REASONS.join(', ')}`);
      }
      const gate = service.pause(reason);
      return outboxNoStore(c, { paused: true, gate });
    }
    return outboxResume(c, service, body);
  }));

  app.post('/api/v1/outbox/:commandId/resolve', outboxRoute(async (c) => {
    const service = outboxServiceForRequest(c);
    if (!service) return authGateDeny(c, 401, 'auth/not-signed-in', 'not signed in');
    const parsed = await readOutboxJson(c);
    if (!parsed.ok) return outboxBadBody(c, parsed);
    const action = parsed.body.action;
    if (!OUTBOX_RESOLUTION_ACTIONS.includes(action)) {
      return authGateDeny(c, 400, 'outbox/invalid-resolution', `action must be one of ${OUTBOX_RESOLUTION_ACTIONS.join(', ')}`);
    }
    const commandId = c.req.param('commandId');
    const entry = service.get(commandId);
    if (!entry) return authGateDeny(c, 404, 'outbox/not-found', 'no outbox entry for this commandId');
    const denied = outboxEntryCheck(c, entry, 'write');
    if (denied) return denied;
    const updated = service.resolve({ commandId, action });
    return outboxNoStore(c, { entry: updated, resolved: action });
  }));

  app.post('/api/v1/outbox/:commandId/attachments/:attachmentId/progress', outboxRoute(async (c) => {
    const service = outboxServiceForRequest(c);
    if (!service) return authGateDeny(c, 401, 'auth/not-signed-in', 'not signed in');
    const parsed = await readOutboxJson(c);
    if (!parsed.ok) return outboxBadBody(c, parsed);
    const body = parsed.body;
    const commandId = c.req.param('commandId');
    const entry = service.get(commandId);
    if (!entry) return authGateDeny(c, 404, 'outbox/not-found', 'no outbox entry for this commandId');
    const denied = outboxEntryCheck(c, entry, 'write');
    if (denied) return denied;
    if (!Number.isInteger(body.uploadedBytes)) {
      return authGateDeny(c, 400, 'outbox/invalid-upload-progress', 'uploadedBytes must be a non-negative integer');
    }
    const attachment = service.recordAttachmentProgress({
      commandId, attachmentId: c.req.param('attachmentId'),
      uploadedBytes: body.uploadedBytes, complete: body.complete === true, checksum: body.checksum ?? null,
    });
    return outboxNoStore(c, { attachment, entry: service.get(commandId) });
  }));

  // --- V6.4 §9 U04 explicit capture consent routes ---------------------------
  // The host service (captureService.js) bridges the pure capturePolicy state
  // machine to real filesystem facts. This block only wires it:
  //   * approved roots are derived server-side from project rows this
  //     principal may write via w58 (projects.repo_path and
  //     repositories.local_path). No request body can add or replace a root.
  //   * screenshot origins come only from server/owner configuration
  //     (createApp option, SHALL_CAPTURE_ALLOWED_ORIGINS env, or the owner
  //     settings file <dataDir>/capture-settings.json). Exact origins only —
  //     wildcards are discarded and the request Origin header is never used.
  //   * authorize() runs inside the request's AsyncLocalStorage context and
  //     re-checks the live account plus w58 workspace/project write on EVERY
  //     preview and dispatch call. No context ⇒ deny.
  //   * auditSink writes the policy's already-redacted events to the existing
  //     audit_events table (ids/codes/counts only, never paths or pixels).
  // There is no timer, watcher, clipboard read, screenshot or file write here:
  // every preview needs a literal `userInitiated: true` on an explicit POST.
  const captureContext = new AsyncLocalStorage();
  const CAPTURE_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
  const captureOwners = new Map();
  const captureConsents = new Map();
  const CAPTURE_MAX_OWNED_PREVIEWS = 4000;

  // Server/owner-only screenshot origin allowlist. Exact strings only.
  const captureFileOrigins = () => {
    try {
      const file = join(runtimeDataDir, 'capture-settings.json');
      if (!existsSync(file)) return [];
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(parsed?.allowedOrigins)) return parsed.allowedOrigins;
      if (Array.isArray(parsed?.origins)) return parsed.origins;
      return [];
    } catch { return []; }
  };
  const captureAllowedOriginsFor = ({ workspaceId } = {}) => {
    const out = [];
    const add = (value) => {
      if (typeof value !== 'string') return;
      const trimmed = value.trim();
      if (!trimmed || trimmed.includes('*')) return; // exact origins only; never a wildcard
      out.push(trimmed);
    };
    if (typeof captureAllowedOrigins === 'function') {
      try {
        const resolved = captureAllowedOrigins({ workspaceId });
        if (Array.isArray(resolved)) resolved.forEach(add);
        else if (resolved && typeof resolved === 'object') {
          add(resolved.origin);
          if (Array.isArray(resolved.origins)) resolved.origins.forEach(add);
        }
      } catch { /* fail closed: no allowlist from a broken provider */ }
    } else if (Array.isArray(captureAllowedOrigins)) {
      captureAllowedOrigins.forEach(add);
    } else if (captureAllowedOrigins && typeof captureAllowedOrigins === 'object') {
      const list = captureAllowedOrigins[workspaceId];
      if (Array.isArray(list)) list.forEach(add);
    }
    for (const item of String(process.env.SHALL_CAPTURE_ALLOWED_ORIGINS ?? '').split(',')) add(item);
    captureFileOrigins().forEach(add);
    return [...new Set(out)];
  };

  const captureAccessibleProjectIds = (ctx, workspaceId, action) => {
    if (!ctx || ctx.kind !== 'session' || !ctx.principal || typeof ctx.principal.accountId !== 'string') return [];
    let accessible;
    try { accessible = new Set(principalAuthz.accessibleIds(ctx, { type: 'project', action })); }
    catch { return []; }
    return db.prepare('SELECT id FROM projects WHERE workspace_id = ?').all(workspaceId)
      .map((row) => row.id).filter((id) => accessible.has(id));
  };

  // Approved roots are read from the DB on every call (never from a request),
  // limited to projects in this workspace the CURRENT principal may write.
  const captureRootsFor = ({ workspaceId } = {}) => {
    const ctx = captureContext.getStore();
    if (!ctx || typeof workspaceId !== 'string' || !workspaceId) return [];
    const projectIds = captureAccessibleProjectIds(ctx, workspaceId, 'write');
    if (!projectIds.length) return [];
    const marks = projectIds.map(() => '?').join(',');
    const roots = [];
    for (const row of db.prepare(`SELECT repo_path AS root FROM projects WHERE id IN (${marks})`).all(...projectIds)) {
      if (typeof row.root === 'string' && row.root.trim()) roots.push(row.root.trim());
    }
    for (const row of db.prepare(`SELECT local_path AS root FROM repositories WHERE project_id IN (${marks})`).all(...projectIds)) {
      if (typeof row.root === 'string' && row.root.trim()) roots.push(row.root.trim());
    }
    return [...new Set(roots)];
  };

  const captureAccountActive = (ctx) => {
    try {
      const row = db.prepare(`SELECT a.status AS account_status, u.status AS user_status
        FROM shall_accounts a JOIN users u ON u.id = a.user_id WHERE a.id = ?`)
        .get(ctx.principal.accountId);
      return Boolean(row && row.account_status === 'active' && row.user_status === 'active');
    } catch { return false; }
  };

  // Per-request principal authorization: a live session account plus a w58
  // write grant on the workspace (or on at least one project inside it).
  const captureWorkspaceAllowed = (ctx, workspaceId, action = 'read') => {
    if (!ctx || ctx.kind !== 'session' || !ctx.principal || typeof ctx.principal.accountId !== 'string'
      || typeof workspaceId !== 'string' || !workspaceId) return false;
    if (!captureAccountActive(ctx)) return false;
    try {
      if (principalAuthz.check(ctx, { type: 'workspace', id: workspaceId, action }).allowed === true) return true;
      // A write grant on the workspace/project can always read its own capture
      // preview records (a write-only share need not also list `read`).
      if (action === 'read'
        && principalAuthz.check(ctx, { type: 'workspace', id: workspaceId, action: 'write' }).allowed === true) return true;
    } catch { /* an explicit project-level share may still allow */ }
    if (captureAccessibleProjectIds(ctx, workspaceId, action).length > 0) return true;
    return action === 'read' && captureAccessibleProjectIds(ctx, workspaceId, 'write').length > 0;
  };

  // The policy calls this at preview AND again at dispatch (consent). The
  // principal comes only from the AsyncLocalStorage set by the route wrapper.
  const captureAuthorize = (payload) => {
    const ctx = captureContext.getStore();
    if (!ctx || ctx.kind !== 'session' || !ctx.principal || typeof ctx.principal.accountId !== 'string') return false;
    const workspaceId = typeof payload?.workspaceId === 'string' ? payload.workspaceId : '';
    if (!workspaceId) return false;
    if (payload?.operation !== 'preview' && payload?.operation !== 'dispatch') return false;
    if (!captureAccountActive(ctx)) return false;
    try {
      if (principalAuthz.check(ctx, { type: 'workspace', id: workspaceId, action: 'write' }).allowed === true) {
        return { allowed: true, grantId: `w58_ws_${workspaceId}_write` };
      }
      const projectIds = captureAccessibleProjectIds(ctx, workspaceId, 'write');
      if (projectIds.length) return { allowed: true, grantId: `w58_proj_${projectIds.slice().sort()[0]}_write` };
    } catch { return false; }
    return false;
  };

  // Redacted audit sink → existing audit_events table (plus an optional test
  // hook). The policy event already carries ids/codes/counts only; no path,
  // name, digest, image metadata or prompt is ever passed here.
  const captureAuditSink = (event) => {
    const ctx = captureContext.getStore();
    db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, project_id, action, payload_json)
      VALUES (?,?,?,?,?,?,?)`).run(
      `capture_${randomUUID().slice(0, 12)}`,
      typeof event?.at === 'string' ? event.at : new Date().toISOString(),
      ctx?.principal?.tenantId ?? null,
      ctx?.principal?.userId ?? null,
      null,
      `capture.${String(event?.type ?? 'event').slice(0, 80)}`,
      JSON.stringify(event),
    );
    if (typeof captureAuditSinkHook === 'function') captureAuditSinkHook(event);
  };

  const captureService = createCaptureService({
    roots: captureRootsFor,
    origins: captureAllowedOriginsFor,
    authorize: captureAuthorize,
    auditSink: captureAuditSink,
    ...(typeof captureNow === 'function' ? { clock: captureNow } : {}),
    ...(captureInitialOptIn && typeof captureInitialOptIn === 'object' ? { optIn: captureInitialOptIn } : {}),
    ...(Number.isInteger(capturePreviewTtlMs) ? { previewTtlMs: capturePreviewTtlMs } : {}),
    ...(typeof captureScreenshotMeta === 'function' ? { screenshotMeta: captureScreenshotMeta } : {}),
  });

  const captureNoStore = (c, payload, status = 200) => {
    c.header('cache-control', 'no-store');
    return c.json(payload, status);
  };
  const CAPTURE_ERROR_STATUS = Object.freeze({
    'capture/not-found': 404,
    'capture/authorization-denied': 403,
    'capture/authorization-revoked': 403,
    'capture/invalid-state': 409,
    'capture/expired': 409,
    'capture/preview-changed': 409,
    'capture/confirmation-required': 400,
    'capture/permission-required': 400,
    'capture/feature-disabled': 400,
    'capture/user-action-required': 400,
    'capture/body-too-large': 413,
  });
  const captureErrorResponse = (c, error) => {
    const raw = typeof error?.code === 'string' ? error.code : '';
    const code = raw.startsWith('capture/') ? raw : 'capture/route-failed';
    const status = CAPTURE_ERROR_STATUS[code] ?? (code === 'capture/route-failed' ? 500 : 400);
    const payload = {
      error: status >= 500 ? 'capture request failed'
        : (typeof error?.message === 'string' && error.message ? error.message : 'capture request failed'),
      code,
    };
    const previewId = typeof error?.previewId === 'string' ? error.previewId
      : (typeof error?.details?.previewId === 'string' ? error.details.previewId : null);
    if (previewId) payload.previewId = previewId;
    if (typeof error?.details?.reason === 'string' && error.details.reason) payload.reason = error.details.reason;
    return captureNoStore(c, payload, status);
  };
  const withCaptureAuth = (handler) => async (c) => {
    const ctx = c.get('authContext') ?? null;
    if (!ctx || ctx.kind !== 'session' || !ctx.principal || typeof ctx.principal.accountId !== 'string'
      || !ctx.principal.accountId) {
      return captureNoStore(c, { error: 'not signed in', code: 'auth/not-signed-in' }, 401);
    }
    try { return await captureContext.run(ctx, () => handler(c, ctx)); }
    catch (error) { return captureErrorResponse(c, error); }
  };
  const captureBodyError = (c, parsed) => parsed.tooLarge
    ? captureNoStore(c, { error: 'capture request body is too large', code: 'capture/body-too-large' }, 413)
    : captureNoStore(c, { error: 'capture request body must be a JSON object', code: 'capture/invalid-request' }, 400);
  const readCaptureBody = async (c) => {
    const declared = Number(c.req.header('content-length'));
    if (Number.isFinite(declared) && declared > CAPTURE_BODY_LIMIT_BYTES) return { ok: false, tooLarge: true };
    let raw;
    try { raw = await c.req.text(); } catch { return { ok: false }; }
    if (typeof raw !== 'string') return { ok: false };
    if (Buffer.byteLength(raw, 'utf8') > CAPTURE_BODY_LIMIT_BYTES) return { ok: false, tooLarge: true };
    if (!raw.trim()) return { ok: true, body: {} };
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
      return { ok: true, body: parsed };
    } catch { return { ok: false }; }
  };
  const captureUnknownFields = (body, allowed) => Object.keys(body).find((key) => !allowed.has(key)) ?? null;
  const rememberCaptureOwner = (previewId, accountId) => {
    if (typeof previewId !== 'string' || !previewId || typeof accountId !== 'string' || !accountId) return;
    if (captureOwners.has(previewId)) captureOwners.delete(previewId);
    captureOwners.set(previewId, accountId);
    while (captureOwners.size > CAPTURE_MAX_OWNED_PREVIEWS) {
      const oldest = captureOwners.keys().next().value;
      if (oldest === undefined) break;
      captureOwners.delete(oldest);
    }
  };
  // consentId (dispatchId) → previewId, so a dispatch read after complete/fail/
  // cancel still answers 409 invalid-state instead of leaking an existence
  // oracle difference between "never existed" (404) and "was closed" (409).
  const rememberCaptureConsent = (dispatchId, previewId) => {
    if (typeof dispatchId !== 'string' || !dispatchId || typeof previewId !== 'string' || !previewId) return;
    if (captureConsents.has(dispatchId)) captureConsents.delete(dispatchId);
    captureConsents.set(dispatchId, previewId);
    while (captureConsents.size > CAPTURE_MAX_OWNED_PREVIEWS) {
      const oldest = captureConsents.keys().next().value;
      if (oldest === undefined) break;
      captureConsents.delete(oldest);
    }
  };
  const captureOwnedSnapshot = (ctx, previewId, action) => {
    if (typeof previewId !== 'string' || !previewId) return null;
    if (captureOwners.get(previewId) !== ctx.principal.accountId) return null;
    const snapshot = captureService.getPreview(previewId);
    if (!snapshot) return null;
    if (!captureWorkspaceAllowed(ctx, snapshot.workspaceId, action)) return null;
    return snapshot;
  };
  const capturePreviewNotFound = (c) => captureNoStore(c,
    { error: 'capture preview not found', code: 'capture/not-found' }, 404);
  const captureRequireInstanceOwner = (c, ctx) => authIsInstanceOwner(ctx)
    ? null
    : captureNoStore(c, { error: 'capture settings are restricted to the instance owner', code: 'authz/forbidden' }, 403);

  // ---- explicit Finder selection preview -----------------------------------
  app.post('/api/v1/capture/finder/preview', withCaptureAuth(async (c, ctx) => {
    const parsed = await readCaptureBody(c);
    if (!parsed.ok) return captureBodyError(c, parsed);
    const body = parsed.body;
    const unknown = captureUnknownFields(body, new Set(
      ['userInitiated', 'workspaceId', 'action', 'kind', 'selection', 'destination']));
    if (unknown) return captureNoStore(c,
      { error: `unknown capture request field: ${unknown}`, code: 'capture/invalid-request' }, 400);
    if (body.userInitiated !== true) return captureNoStore(c,
      { error: 'an explicit user action is required (userInitiated: true)', code: 'capture/user-action-required' }, 400);
    if (typeof body.workspaceId !== 'string' || !body.workspaceId.trim()) return captureNoStore(c,
      { error: 'workspaceId is required', code: 'capture/invalid-request' }, 400);
    const workspaceId = body.workspaceId.trim();
    if (!captureWorkspaceAllowed(ctx, workspaceId, 'write')) return captureNoStore(c,
      { error: 'workspace not found for this principal', code: 'authz/not-found' }, 404);
    const request = { userInitiated: true, workspaceId, action: body.action };
    if (body.kind !== undefined) request.kind = body.kind;
    if (body.selection !== undefined) request.selection = body.selection;
    if (body.destination !== undefined) request.destination = body.destination;
    try {
      const snapshot = captureService.previewFinder(request);
      rememberCaptureOwner(snapshot.previewId, ctx.principal.accountId);
      return captureNoStore(c, snapshot, 200);
    } catch (error) {
      if (typeof error?.previewId === 'string') rememberCaptureOwner(error.previewId, ctx.principal.accountId);
      throw error;
    }
  }));

  // ---- explicit screenshot metadata preview (no pixels, no capture) -------
  app.post('/api/v1/capture/screenshots/preview', withCaptureAuth(async (c, ctx) => {
    const parsed = await readCaptureBody(c);
    if (!parsed.ok) return captureBodyError(c, parsed);
    const body = parsed.body;
    const unknown = captureUnknownFields(body, new Set(
      ['userInitiated', 'workspaceId', 'action', 'kind', 'origin', 'image', 'crop', 'redactions', 'permission']));
    if (unknown) return captureNoStore(c,
      { error: `unknown capture request field: ${unknown}`, code: 'capture/invalid-request' }, 400);
    if (body.userInitiated !== true) return captureNoStore(c,
      { error: 'an explicit user action is required (userInitiated: true)', code: 'capture/user-action-required' }, 400);
    if (typeof body.workspaceId !== 'string' || !body.workspaceId.trim()) return captureNoStore(c,
      { error: 'workspaceId is required', code: 'capture/invalid-request' }, 400);
    const workspaceId = body.workspaceId.trim();
    if (!captureWorkspaceAllowed(ctx, workspaceId, 'write')) return captureNoStore(c,
      { error: 'workspace not found for this principal', code: 'authz/not-found' }, 404);
    const request = { userInitiated: true, workspaceId, action: body.action };
    for (const key of ['kind', 'origin', 'image', 'crop', 'redactions', 'permission']) {
      if (body[key] !== undefined) request[key] = body[key];
    }
    try {
      const snapshot = captureService.previewScreenshot(request);
      rememberCaptureOwner(snapshot.previewId, ctx.principal.accountId);
      return captureNoStore(c, snapshot, 200);
    } catch (error) {
      if (typeof error?.previewId === 'string') rememberCaptureOwner(error.previewId, ctx.principal.accountId);
      throw error;
    }
  }));

  // ---- list + single lookup (owner-scoped, workspace-authorized) ----------
  app.get('/api/v1/capture/previews', withCaptureAuth((c, ctx) => {
    const filter = {};
    const workspaceId = c.req.query('workspaceId');
    const kind = c.req.query('kind');
    const state = c.req.query('state');
    if (workspaceId !== undefined && workspaceId !== '') {
      if (!captureWorkspaceAllowed(ctx, workspaceId, 'read')) return captureNoStore(c,
        { error: 'workspace not found for this principal', code: 'authz/not-found' }, 404);
      filter.workspaceId = workspaceId;
    }
    if (kind !== undefined && kind !== '') filter.kind = kind;
    if (state !== undefined && state !== '') filter.state = state;
    const previews = captureService.list(filter).filter((snapshot) =>
      captureOwners.get(snapshot.previewId) === ctx.principal.accountId
      && captureWorkspaceAllowed(ctx, snapshot.workspaceId, 'read'));
    return captureNoStore(c, { previews }, 200);
  }));
  app.get('/api/v1/capture/previews/:id', withCaptureAuth((c, ctx) => {
    const snapshot = captureOwnedSnapshot(ctx, c.req.param('id'), 'read');
    if (!snapshot) return capturePreviewNotFound(c);
    return captureNoStore(c, snapshot, 200);
  }));

  // ---- explicit permission request / resolve (state transitions only) -----
  app.post('/api/v1/capture/previews/:id/permission/request', withCaptureAuth((c, ctx) => {
    const id = c.req.param('id');
    if (!captureOwnedSnapshot(ctx, id, 'write')) return capturePreviewNotFound(c);
    return captureNoStore(c, captureService.requestPermission(id), 200);
  }));
  app.post('/api/v1/capture/previews/:id/permission/resolve', withCaptureAuth(async (c, ctx) => {
    const id = c.req.param('id');
    if (!captureOwnedSnapshot(ctx, id, 'write')) return capturePreviewNotFound(c);
    const parsed = await readCaptureBody(c);
    if (!parsed.ok) return captureBodyError(c, parsed);
    const unknown = captureUnknownFields(parsed.body, new Set(['granted']));
    if (unknown) return captureNoStore(c,
      { error: `unknown resolve field: ${unknown}`, code: 'capture/invalid-request' }, 400);
    if (typeof parsed.body.granted !== 'boolean') return captureNoStore(c,
      { error: 'granted must be a boolean', code: 'capture/invalid-request' }, 400);
    return captureNoStore(c, captureService.resolvePermission(id, { granted: parsed.body.granted }), 200);
  }));

  // ---- consent (exact digest + literal confirm:true) ----------------------
  app.post('/api/v1/capture/previews/:id/consent', withCaptureAuth(async (c, ctx) => {
    const id = c.req.param('id');
    if (!captureOwnedSnapshot(ctx, id, 'write')) return capturePreviewNotFound(c);
    const parsed = await readCaptureBody(c);
    if (!parsed.ok) return captureBodyError(c, parsed);
    const body = parsed.body;
    const approval = {};
    if (body.digest !== undefined) approval.digest = body.digest;
    if (body.confirm !== undefined) approval.confirm = body.confirm;
    const unknown = captureUnknownFields(body, new Set(['digest', 'confirm']));
    if (unknown) return captureNoStore(c,
      { error: `unknown consent field: ${unknown}`, code: 'capture/invalid-request' }, 400);
    const consented = captureService.consent(id, approval);
    if (consented && typeof consented.consentId === 'string') rememberCaptureConsent(consented.consentId, id);
    return captureNoStore(c, consented, 200);
  }));

  // ---- metadata-only dispatch read (never executes anything) --------------
  app.get('/api/v1/capture/consents/:consentId/dispatch', withCaptureAuth((c, ctx) => {
    const consentId = c.req.param('consentId');
    if (typeof consentId !== 'string' || !consentId) return capturePreviewNotFound(c);
    let ownedPreviewId = null;
    const mappedPreviewId = captureConsents.get(consentId);
    if (mappedPreviewId && captureOwners.get(mappedPreviewId) === ctx.principal.accountId) ownedPreviewId = mappedPreviewId;
    if (!ownedPreviewId && captureOwners.get(consentId) === ctx.principal.accountId) ownedPreviewId = consentId;
    if (!ownedPreviewId) {
      const match = captureService.list().find((snapshot) => snapshot.consentId === consentId);
      if (match && captureOwners.get(match.previewId) === ctx.principal.accountId) ownedPreviewId = match.previewId;
    }
    if (!ownedPreviewId) return capturePreviewNotFound(c);
    if (!captureOwnedSnapshot(ctx, ownedPreviewId, 'read')) return capturePreviewNotFound(c);
    const dispatch = captureService.getDispatch(consentId);
    if (!dispatch) return captureNoStore(c, {
      error: 'no active dispatch for this consent; it was cancelled, revoked, expired, completed or failed',
      code: 'capture/invalid-state',
    }, 409);
    return captureNoStore(c, { dispatch }, 200);
  }));

  // ---- explicit state changes ---------------------------------------------
  const captureReasonDetails = (body) => (body.reason === undefined ? {} : { reason: body.reason });
  for (const action of ['cancel', 'deny', 'revoke', 'complete', 'fail']) {
    app.post(`/api/v1/capture/previews/:id/${action}`, withCaptureAuth(async (c, ctx) => {
      const id = c.req.param('id');
      if (!captureOwnedSnapshot(ctx, id, 'write')) return capturePreviewNotFound(c);
      let details = {};
      if (action !== 'complete') {
        const parsed = await readCaptureBody(c);
        if (!parsed.ok) return captureBodyError(c, parsed);
        const unknown = captureUnknownFields(parsed.body, new Set(['reason']));
        if (unknown) return captureNoStore(c,
          { error: `unknown ${action} field: ${unknown}`, code: 'capture/invalid-request' }, 400);
        details = captureReasonDetails(parsed.body);
      }
      const snapshot = action === 'complete'
        ? captureService.complete(id)
        : captureService[action](id, details);
      return captureNoStore(c, snapshot, 200);
    }));
  }

  // ---- audit (redacted; own previews only, owner also sees opt-in events) --
  app.get('/api/v1/capture/audit', withCaptureAuth((c, ctx) => {
    const filter = {};
    const previewId = c.req.query('previewId');
    const type = c.req.query('type');
    const afterSeq = c.req.query('afterSeq');
    const limit = c.req.query('limit');
    if (previewId !== undefined && previewId !== '') {
      if (!captureOwnedSnapshot(ctx, previewId, 'read')) return capturePreviewNotFound(c);
      filter.previewId = previewId;
    }
    if (type !== undefined && type !== '') filter.type = type;
    if (afterSeq !== undefined && afterSeq !== '') filter.afterSeq = Number(afterSeq);
    if (limit !== undefined && limit !== '') filter.limit = Number(limit);
    let events = captureService.audit(filter);
    if (!filter.previewId) {
      const instanceOwner = authIsInstanceOwner(ctx);
      events = events.filter((event) => {
        if (event.previewId && captureOwners.get(event.previewId) === ctx.principal.accountId) return true;
        return instanceOwner && event.previewId === null && event.type === 'opt_in_changed';
      });
    }
    return captureNoStore(c, { events }, 200);
  }));

  // ---- owner-only global capture opt-in / revoke-all ----------------------
  app.get('/api/v1/capture/opt-in', withCaptureAuth((c, ctx) => captureNoStore(c,
    { optIn: captureService.getOptIn(), owner: authIsInstanceOwner(ctx) }, 200)));
  app.put('/api/v1/capture/opt-in', withCaptureAuth(async (c, ctx) => {
    const denied = captureRequireInstanceOwner(c, ctx);
    if (denied) return denied;
    const parsed = await readCaptureBody(c);
    if (!parsed.ok) return captureBodyError(c, parsed);
    const unknown = captureUnknownFields(parsed.body, new Set(['finder', 'screenshots']));
    if (unknown) return captureNoStore(c,
      { error: `unknown opt-in field: ${unknown}`, code: 'capture/invalid-opt-in' }, 400);
    return captureNoStore(c, captureService.setOptIn(parsed.body), 200);
  }));
  app.post('/api/v1/capture/revoke-all', withCaptureAuth(async (c, ctx) => {
    const denied = captureRequireInstanceOwner(c, ctx);
    if (denied) return denied;
    const parsed = await readCaptureBody(c);
    if (!parsed.ok) return captureBodyError(c, parsed);
    const unknown = captureUnknownFields(parsed.body, new Set(['reason']));
    if (unknown) return captureNoStore(c,
      { error: `unknown revoke-all field: ${unknown}`, code: 'capture/invalid-request' }, 400);
    return captureNoStore(c, captureService.revokeAll(captureReasonDetails(parsed.body)), 200);
  }));

  // --- V6.4 O03 safe repair API: collector + executor over the pure planner ---
  // The planner is pure; this host collects read-only observations from the
  // real profile roots, maps the read-only diagnostics report onto known
  // repair issue codes, and requires an explicit fingerprint-bound owner
  // confirmation before the executor re-observes and applies ready actions.
  const repairCliPaths = resolveRuntimePaths(process.env);
  const defaultRepairRoots = {
    dataDir: runtimeDataDir,
    backupDir: effectiveBackupDir,
    runDir: repairCliPaths.runDir,
    logDir: repairCliPaths.logDir,
    cacheDir: join(runtimeDataDir, 'cache'),
    tempDir: join(runtimeDataDir, 'tmp'),
  };
  const effectiveRepairRoots = { ...defaultRepairRoots };
  if (repairRoots && typeof repairRoots === 'object' && !Array.isArray(repairRoots)) {
    for (const key of Object.keys(defaultRepairRoots)) {
      if (typeof repairRoots[key] === 'string') effectiveRepairRoots[key] = repairRoots[key];
    }
  }
  const repairService = createRepairService({
    roots: effectiveRepairRoots,
    ...(typeof repairNow === 'function' ? { now: repairNow } : {}),
    ...(repairPolicy && typeof repairPolicy === 'object' ? { policy: repairPolicy } : {}),
    ...(typeof repairIsPidAlive === 'function' ? { isPidAlive: repairIsPidAlive } : {}),
    diagnostics: async (requestUrl) => {
      if (typeof repairDiagnostics === 'function') return repairDiagnostics(requestUrl);
      const snapshot = await collectRuntimeDiagnosticsSnapshot(requestUrl);
      const report = evaluateRuntimeDiagnostics(snapshot);
      const validation = validateRuntimeDiagnosticsReport(report);
      return validation.valid ? report : null;
    },
  });
  const repairJson = (c, payload, status = 200) => {
    c.header('cache-control', 'no-store');
    return c.json(payload, status);
  };
  const readRepairJsonBody = async (c) => {
    const declared = Number(c.req.header('content-length'));
    if (Number.isFinite(declared) && declared > REPAIR_API_LIMITS.maxJsonBodyBytes) return { ok: false, tooLarge: true };
    let raw;
    try { raw = await c.req.text(); } catch { return { ok: false }; }
    if (typeof raw !== 'string') return { ok: false };
    if (raw.length > REPAIR_API_LIMITS.maxJsonBodyBytes) return { ok: false, tooLarge: true };
    if (raw.trim() === '') return { ok: true, body: {} };
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
      return { ok: true, body: parsed };
    } catch { return { ok: false }; }
  };

  // Read-only preview: never writes a file, never creates the audit database.
  app.post('/api/v1/repairs/preview', async (c) => {
    const parsed = await readRepairJsonBody(c);
    if (!parsed.ok) {
      return repairJson(c, {
        ok: false, code: parsed.tooLarge ? 'repair/body-too-large' : 'repair/invalid-body',
        error: parsed.tooLarge ? 'repair request body is too large' : 'repair request body must be a JSON object',
      }, parsed.tooLarge ? 413 : 400);
    }
    try {
      const result = await repairService.preview({ requestUrl: c.req.url });
      return repairJson(c, result.body, result.status);
    } catch {
      return repairJson(c, { ok: false, error: 'repair preview unavailable', code: 'repair/preview-failed' }, 500);
    }
  });

  // Apply: explicit confirmation + the preview fingerprint are required. The
  // executor re-observes, creates/verifies its own backups and applies only
  // planner-ready allow-listed actions; a stale fingerprint is refused.
  app.post('/api/v1/repairs/apply', async (c) => {
    const parsed = await readRepairJsonBody(c);
    if (!parsed.ok) {
      return repairJson(c, {
        ok: false, code: parsed.tooLarge ? 'repair/body-too-large' : 'repair/invalid-body',
        error: parsed.tooLarge ? 'repair request body is too large' : 'repair request body must be a JSON object',
      }, parsed.tooLarge ? 413 : 400);
    }
    try {
      const result = await repairService.apply(parsed.body, { requestUrl: c.req.url });
      return repairJson(c, result.body, result.status);
    } catch {
      return repairJson(c, { ok: false, error: 'repair apply failed', code: 'repair/apply-failed' }, 500);
    }
  });

  // Append-only audit trail (newest first). Optional ?limit=1..200 and
  // ?planFingerprint=<64 hex>. Reading never creates the audit database.
  app.get('/api/v1/repairs/audit', (c) => {
    try {
      const result = repairService.audit({
        limit: c.req.query('limit'),
        planFingerprint: c.req.query('planFingerprint'),
      });
      return repairJson(c, result.body, result.status);
    } catch {
      return repairJson(c, { ok: false, error: 'repair audit unavailable', code: 'repair/audit-failed' }, 500);
    }
  });

  app.get('/api/v1/runtime/diagnostics', async (c) => {
    try {
      const snapshot = await collectRuntimeDiagnosticsSnapshot(c.req.url);
      const report = evaluateRuntimeDiagnostics(snapshot);
      const validation = validateRuntimeDiagnosticsReport(report);
      if (!validation.valid) return c.json({ error: 'runtime diagnostics report failed validation' }, 500);
      // Validation + the 64 KiB cap happen again inside serializeRuntimeDiagnostics.
      return c.body(serializeRuntimeDiagnostics(report), 200, {
        'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      });
    } catch (error) {
      return c.json({ error: 'runtime diagnostics unavailable', code: typeof error?.code === 'string' ? error.code : null }, 500);
    }
  });

  // --- V5.0 Operational Trust — Diagnose Shall --------------------------------
  app.get('/api/v1/health/diagnose', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    try {
      return c.json(health.diagnose({ projectId, runtime: { scheduler: { started: scheduler.started, active: scheduler.active?.size ?? 0 }, uptimeSeconds: Math.floor(process.uptime()), memoryBytes: process.memoryUsage().rss } }));
    } catch (error) { return productError(c, error); }
  });

  // --- Operational Trust explicit repair plans ---------------------------------
  app.get('/api/v1/health/repairs/capabilities', (c) => c.json(health.repairCapabilities()));
  app.get('/api/v1/health/repairs/audit', (c) => {
    const projectId = c.req.query('projectId') ?? null; const limit = c.req.query('limit') === undefined ? 50 : Number(c.req.query('limit'));
    try { return c.json({ records: health.listRepairAudit({ projectId, limit }) }); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/health/repairs/plans', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'repair plan body must be an object' }, 400);
    try { return c.json(health.planRepair({ projectId: body.projectId ?? null, actions: body.actions, reason: body.reason ?? '', dryRun: body.dryRun === true, actor: bootstrap.owner.id }), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/health/repairs/:planId', (c) => { try { return c.json(health.getRepairStatus(c.req.param('planId'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/health/repairs/:planId/apply', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(await health.applyRepair(c.req.param('planId'), { confirm: body?.confirm === true, actor: bootstrap.owner.id, reason: body?.reason ?? null })); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/health/repairs/:planId/rollback', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(health.rollbackRepair(c.req.param('planId'), { confirm: body?.confirm === true, actor: bootstrap.owner.id, reason: body?.reason ?? null })); } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Parallel Implementation Variants ---------------------------------
  app.get('/api/v1/variants/groups', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ groups: variants.listGroups({ projectId, status: c.req.query('status') ?? null }) });
  });
  app.post('/api/v1/variants/groups', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(variants.createGroup(body), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/variants/groups/:id', (c) => {
    const g = variants.getGroup(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!g || (projectId && g.projectId !== projectId)) return c.json({ error: 'variant group not found in the explicit project' }, 404);
    return c.json(g);
  });
  app.post('/api/v1/variants/groups/:id/items', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const g = variants.getGroup(c.req.param('id')); if (!g) return c.json({ error: 'variant group not found' }, 404);
      if (body.projectId && body.projectId !== g.projectId) return c.json({ error: 'variant group not found in the explicit project' }, 404);
      return c.json(variants.addVariant(g.id, body), 201);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/variants/items/:id/measurements', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const v = db.prepare('SELECT id, project_id, group_id FROM variants WHERE id = ?').get(c.req.param('id'));
      if (!v || (body.projectId && body.projectId !== v.project_id)) return c.json({ error: 'variant not found in the explicit project' }, 404);
      return c.json(variants.recordMeasurement(v.id, body), 201);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/variants/items/:id/reject', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(variants.rejectVariant(c.req.param('id'), { reason: body.reason, actor: body.actor ?? 'owner' })); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/variants/groups/:id/compare', (c) => {
    const g = variants.getGroup(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!g || (projectId && g.projectId !== projectId)) return c.json({ error: 'variant group not found in the explicit project' }, 404);
    return c.json(variants.compare(g.id));
  });
  app.post('/api/v1/variants/groups/:id/select', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const g = variants.getGroup(c.req.param('id')); if (!g) return c.json({ error: 'variant group not found' }, 404);
      if (body.projectId && body.projectId !== g.projectId) return c.json({ error: 'variant group not found in the explicit project' }, 404);
      return c.json(variants.select(g.id, body));
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/variants/groups/:id/decisions', (c) => { try { return c.json({ groupId: c.req.param('id'), decisions: variants.decisions(c.req.param('id')) }); } catch (error) { return productError(c, error); } });
  // Read-only recorded-evidence previews: no browser rendering, source diff,
  // git/worktree/filesystem operation, adoption or merge. There is no POST
  // adopt/merge route — the readiness digest is integrity metadata only.
  const scopedVariantGroup = (c) => {
    const g = variants.getGroup(c.req.param('id'));
    return inQueryProject(g, queryProjectId(c)) ? g : null;
  };
  app.get('/api/v1/variants/groups/:id/preview', (c) => {
    const g = scopedVariantGroup(c);
    if (!g) return c.json({ error: 'variant group not found in the explicit project' }, 404);
    try { return c.json(variants.candidatePreview(g.id, { variantId: c.req.query('variantId') || null, requiredMetrics: queryMetrics(c) })); }
    catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/variants/groups/:id/diff', (c) => {
    const g = scopedVariantGroup(c);
    if (!g) return c.json({ error: 'variant group not found in the explicit project' }, 404);
    try {
      return c.json(variants.diffSummary(g.id, {
        baseVariantId: c.req.query('baseVariantId') || null,
        candidateVariantId: c.req.query('candidateVariantId') || null,
        requiredMetrics: queryMetrics(c),
      }));
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/variants/groups/:id/adoption-readiness', (c) => {
    const g = scopedVariantGroup(c);
    if (!g) return c.json({ error: 'variant group not found in the explicit project' }, 404);
    try { return c.json(variants.adoptionReadiness(g.id, { variantId: c.req.query('variantId') || null, requiredMetrics: queryMetrics(c) })); }
    catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/variants/groups/:id/worktree-plan', (c) => {
    const g = scopedVariantGroup(c);
    if (!g) return c.json({ error: 'variant group not found in the explicit project' }, 404);
    try {
      return c.json(variants.worktreeLinkPlan(g.id, {
        variantId: c.req.query('variantId') || null,
        repositoryId: c.req.query('repositoryId') || null,
        worktreeRoot: c.req.query('worktreeRoot') || null,
      }));
    } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Synthetic Personas & Journey Testing ------------------------------
  app.get('/api/v1/synthetic/personas', (c) => {
    const projectId = c.req.query('projectId');
    try { return c.json({ projectId, personas: syntheticUsers.listPersonas({ projectId }) }); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/synthetic/personas', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(syntheticUsers.createPersona(body), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/synthetic/personas/:id', (c) => {
    const p = syntheticUsers.getPersona(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!p || (projectId && p.projectId !== projectId)) return c.json({ error: 'persona not found in the explicit project' }, 404);
    return c.json(p);
  });
  app.get('/api/v1/synthetic/runs', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ runs: syntheticUsers.listRuns({ projectId, personaId: c.req.query('personaId') ?? null, status: c.req.query('status') ?? null }) });
  });
  app.post('/api/v1/synthetic/runs', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(syntheticUsers.createRun(body), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/synthetic/runs/:id', (c) => {
    const r = syntheticUsers.getRun(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
    if (!r || (projectId && r.projectId !== projectId)) return c.json({ error: 'journey run not found in the explicit project' }, 404);
    return c.json(r);
  });
  app.post('/api/v1/synthetic/runs/:id/result', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const run = syntheticUsers.getRun(c.req.param('id')); if (!run) return c.json({ error: 'journey run not found' }, 404);
      if (body.projectId && body.projectId !== run.projectId) return c.json({ error: 'journey run not found in the explicit project' }, 404);
      return c.json(syntheticUsers.recordResult(run.id, body));
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/synthetic/runs/:id/close', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(syntheticUsers.closeRun(c.req.param('id'), { status: body.status, reason: body.reason })); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/synthetic/summary', (c) => {
    const projectId = c.req.query('projectId');
    try { return c.json(syntheticUsers.summary({ projectId })); } catch (error) { return productError(c, error); }
  });

  // Deterministic local journey runner (owner/agent-supplied observations; no
  // browser, network, emulator, shell or filesystem execution).
  const syntheticRunFor = (c, projectId = null) => {
    const run = syntheticUsers.getRun(c.req.param('id'));
    if (!run || (projectId && run.projectId !== projectId)) return null;
    return run;
  };
  app.get('/api/v1/synthetic/runs/:id/journey', (c) => {
    const run = syntheticRunFor(c, c.req.query('projectId') ?? null);
    if (!run) return c.json({ error: 'journey run not found' }, 404);
    return c.json({ journey: syntheticUsers.getJourney(run.id) });
  });
  app.post('/api/v1/synthetic/runs/:id/journey', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const run = syntheticRunFor(c, body?.projectId ?? null);
    if (!run) return c.json({ error: 'journey run not found' }, 404);
    try { return c.json(syntheticUsers.planJourney(run.id, { steps: body.steps, stopOnFailure: body.stopOnFailure }), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/synthetic/runs/:id/journey/steps/:stepKey', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const run = syntheticRunFor(c, body?.projectId ?? null);
    if (!run) return c.json({ error: 'journey run not found' }, 404);
    const input = {}; for (const key of ['observed', 'evidence', 'note']) if (Object.prototype.hasOwnProperty.call(body, key)) input[key] = body[key];
    try { return c.json(syntheticUsers.recordJourneyStep(run.id, c.req.param('stepKey'), input), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/synthetic/runs/:id/journey/steps/:stepKey/skip', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const run = syntheticRunFor(c, body?.projectId ?? null);
    if (!run) return c.json({ error: 'journey run not found' }, 404);
    try { return c.json(syntheticUsers.skipJourneyStep(run.id, c.req.param('stepKey'), { reason: body.reason }), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/synthetic/runs/:id/journey/finish', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const run = syntheticRunFor(c, body?.projectId ?? null);
    if (!run) return c.json({ error: 'journey run not found' }, 404);
    try { return c.json(syntheticUsers.finishJourney(run.id, body), 200); } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Engineering Cost per Outcome ---------------------------------------
  app.get('/api/v1/outcome-economics/outcomes', (c) => {
    try {
      const projectId = c.req.query('projectId') ?? null;
      // Unscoped session list: own attributed rows only (SQL before LIMIT).
      // An explicit projectId is authorized by the project predicate instead.
      const createdBy = c.get('authContext') && !projectId ? sessionActorForRequest(c) : null;
      return c.json({ projectId, outcomes: outcomeEconomics.listOutcomes({ projectId, from: c.req.query('from') ?? null, to: c.req.query('to') ?? null, createdBy }) });
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/outcome-economics/outcomes', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      // Verified session actor wins over any body createdBy; legacy keeps 'owner'.
      return c.json(outcomeEconomics.recordOutcome({ ...body, createdBy: sessionActorForRequest(c) ?? 'owner' }), 201);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/outcome-economics/usage', (c) => {
    try {
      const projectId = c.req.query('projectId') ?? null;
      const createdBy = c.get('authContext') && !projectId ? sessionActorForRequest(c) : null;
      return c.json({ projectId, usage: outcomeEconomics.listUsage({ projectId, costClass: c.req.query('costClass') ?? null, from: c.req.query('from') ?? null, to: c.req.query('to') ?? null, createdBy }) });
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/outcome-economics/usage', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(outcomeEconomics.recordUsage({ ...body, createdBy: sessionActorForRequest(c) ?? 'owner' }), 201);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/outcome-economics/analytics', (c) => { const projectId = c.req.query('projectId'); if (!projectId) return c.json({ error: 'projectId is required' }, 400); try { return c.json(outcomeEconomics.analytics({ projectId, from: c.req.query('from') ?? null, to: c.req.query('to') ?? null })); } catch (error) { return productError(c, error); } });
  // Source-tracked usage batch capture (all-or-nothing, idempotent replay) and
  // the standalone economics joins view. Existing usage/analytics routes above
  // are unchanged and now expose provenance/joins from the service.
  app.post('/api/v1/outcome-economics/usage/capture', async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try { return c.json(outcomeEconomics.captureUsageBatch({ ...body, projectId: scope.projectId }), 201); }
    catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/outcome-economics/joins', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      return c.json(outcomeEconomics.economicsJoins({ projectId: scope.projectId, from: c.req.query('from') ?? null, to: c.req.query('to') ?? null }));
    } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Product Intelligence -----------------------------------------------
  app.get('/api/v1/product-intelligence/sources', (c) => { try { return c.json({ sources: productIntelligence.listSources({ projectId: c.req.query('projectId') }) }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/product-intelligence/sources', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(productIntelligence.addSource(body), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/product-intelligence/observations', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ observations: productIntelligence.listObservations({ projectId, sourceId: c.req.query('sourceId') ?? null, category: c.req.query('category') ?? null, verificationStatus: c.req.query('verificationStatus') ?? null }) });
  });
  app.post('/api/v1/product-intelligence/observations', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(productIntelligence.addObservation(body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/product-intelligence/observations/:id/review', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(productIntelligence.reviewObservation(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/product-intelligence/opportunities', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (!projectId || !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ opportunities: productIntelligence.listOpportunities({ projectId, status: c.req.query('status') ?? null }) });
  });
  app.post('/api/v1/product-intelligence/opportunities', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(productIntelligence.createOpportunity(body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/product-intelligence/opportunities/:id/decide', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(productIntelligence.decideOpportunity(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/product-intelligence/summary', (c) => { try { return c.json(productIntelligence.summary({ projectId: c.req.query('projectId') })); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/product-intelligence/landscape', (c) => { try { return c.json(productIntelligence.landscape({ projectId: c.req.query('projectId') })); } catch (error) { return productError(c, error); } });
  // --- V5 Wave-2 Product Intelligence snapshots / history / linkage ----------
  // Manual, source-bound observations only: no network fetch, no scheduler,
  // no automatic work. Every read requires an explicit existing projectId.
  app.post('/api/v1/product-intelligence/snapshots', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      return c.json(productIntelligence.recordSnapshot({ ...body, projectId: scope.projectId }), 201);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/product-intelligence/snapshots', (c) => {
    const scope = requiredProjectQuery(c);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const rawItems = c.req.query('includeItems');
    if (rawItems !== undefined && !['', '0', '1', 'true', 'false'].includes(rawItems)) return c.json({ error: 'includeItems must be true or false' }, 400);
    try {
      return c.json(productIntelligence.listSnapshots({
        projectId: scope.projectId, sourceId: optionalQueryValue(c, 'sourceId'),
        includeItems: rawItems === 'true' || rawItems === '1',
      }));
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/product-intelligence/snapshot-diff', (c) => {
    const scope = requiredProjectQuery(c);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      return c.json(productIntelligence.snapshotDiff({
        projectId: scope.projectId, sourceId: optionalQueryValue(c, 'sourceId'),
        fromSnapshotId: optionalQueryValue(c, 'fromSnapshotId'), toSnapshotId: optionalQueryValue(c, 'toSnapshotId'),
      }));
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/product-intelligence/price-history', (c) => {
    const scope = requiredProjectQuery(c);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      return c.json(productIntelligence.priceHistory({
        projectId: scope.projectId, sourceId: optionalQueryValue(c, 'sourceId'),
        trackKey: optionalQueryValue(c, 'trackKey'), competitor: optionalQueryValue(c, 'competitor'),
        from: optionalQueryValue(c, 'from'), to: optionalQueryValue(c, 'to'),
      }));
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/product-intelligence/change-summary', (c) => {
    const scope = requiredProjectQuery(c);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      return c.json(productIntelligence.changeSummary({
        projectId: scope.projectId, sourceId: optionalQueryValue(c, 'sourceId'),
        trackKey: optionalQueryValue(c, 'trackKey'), competitor: optionalQueryValue(c, 'competitor'),
        from: optionalQueryValue(c, 'from'), to: optionalQueryValue(c, 'to'),
      }));
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/product-intelligence/backlog-linkage', (c) => {
    const scope = requiredProjectQuery(c);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      return c.json(productIntelligence.backlogLinkage({
        projectId: scope.projectId, sourceId: optionalQueryValue(c, 'sourceId'), trackKey: optionalQueryValue(c, 'trackKey'),
      }));
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/product-intelligence/capabilities', (c) => c.json(productIntelligence.capabilities()));

  // --- V5.0 Shall Design Studio ------------------------------------------------
  app.get('/api/v1/design/systems', (c) => { try { return c.json({ systems: designStudio.listSystems({ projectId: c.req.query('projectId') }) }); } catch (error) { return productError(c, error); } });
  // Session attribution: a verified principal is recorded as created_by
  // (instance owner keeps the legacy 'owner' sentinel); body createdBy ignored.
  app.post('/api/v1/design/systems', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(designStudio.createSystem({ ...body, createdBy: sessionActorForRequest(c) ?? 'owner' }), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/design/systems/:id', (c) => { const s = designStudio.getSystem(c.req.param('id')); const projectId = c.req.query('projectId') ?? null; if (!s || (projectId && s.projectId !== projectId)) return c.json({ error: 'design system not found in the explicit project' }, 404); return c.json(s); });
  app.post('/api/v1/design/systems/:id/approve', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(designStudio.approveSystem(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/design/systems/:id/tokens', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(designStudio.addToken(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/design/systems/:id/components', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(designStudio.addComponent(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/design/components/:id/update', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(designStudio.updateComponent(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/design/systems/:id/annotations', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(designStudio.addAnnotation(c.req.param('id'), { ...body, createdBy: sessionActorForRequest(c) ?? 'owner' }), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/design/annotations/:id/status', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(designStudio.updateAnnotation(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/design/systems/:id/tokens/export', (c) => { try { return c.json(designStudio.exportTokens(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  // Deterministic CSS token export and read-only token snapshot diff. Both
  // enforce the explicit projectId (when supplied) against BOTH systems.
  app.get('/api/v1/design/systems/:id/tokens/css', (c) => {
    const s = designStudio.getSystem(c.req.param('id'));
    if (!inQueryProject(s, queryProjectId(c))) return c.json({ error: 'design system not found in the explicit project' }, 404);
    const prefix = c.req.query('prefix');
    try { return c.json(designStudio.exportCss(s.id, prefix === undefined ? {} : { prefix })); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/design/systems/:id/tokens/contrast', (c) => {
    const s = designStudio.getSystem(c.req.param('id'));
    if (!inQueryProject(s, queryProjectId(c))) return c.json({ error: 'design system not found in the explicit project' }, 404);
    const themesRaw = c.req.query('themes');
    const themes = themesRaw === undefined ? undefined : themesRaw.split(',').map((v) => v.trim()).filter(Boolean);
    const pairsRaw = c.req.query('pairs'); let pairs;
    if (pairsRaw !== undefined) {
      if (pairsRaw.length > 20000) return c.json({ error: 'pairs query is too long' }, 400);
      try { pairs = JSON.parse(pairsRaw); } catch { return c.json({ error: 'pairs must be a JSON array of foreground/background token names' }, 400); }
    }
    const options = { ...(themes === undefined ? {} : { themes }), ...(pairs === undefined ? {} : { pairs }) };
    try { return c.json(designStudio.analyzeContrast(s.id, options)); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/design/systems/:id/tokens/diff', (c) => {
    const id = c.req.param('id');
    const against = c.req.query('against');
    if (against === undefined || against === '') return c.json({ error: 'against is required' }, 400);
    const requestedProject = queryProjectId(c);
    if (requestedProject !== null) {
      const before = designStudio.getSystem(id); const after = designStudio.getSystem(against);
      if (!before || before.projectId !== requestedProject || !after || after.projectId !== requestedProject) {
        return c.json({ error: 'design system not found in the explicit project' }, 404);
      }
    }
    try { return c.json(designStudio.diffTokens(id, against)); } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Managed Preview / Computer Use control state ----------------------
  app.get('/api/v1/previews', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ sessions: previews.listSessions({ projectId, status: c.req.query('status') ?? null }) });
  });
  app.post('/api/v1/previews', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.createSession(body), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/previews/:id', (c) => { const s = previews.getSession(c.req.param('id')); const projectId = c.req.query('projectId') ?? null; if (!s || (projectId && s.projectId !== projectId)) return c.json({ error: 'preview session not found in the explicit project' }, 404); return c.json(s); });
  app.post('/api/v1/previews/:id/takeover', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.takeover(c.req.param('id'), { actor: body.actor ?? 'owner' })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/return-control', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.returnControl(c.req.param('id'), { actor: body.actor ?? 'owner' })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/pause', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.pause(c.req.param('id'), { actor: body.actor ?? 'owner' })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/resume', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.resume(c.req.param('id'), { actor: body.actor ?? 'owner' })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/instructions', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.addInstruction(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/end', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.end(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/revoke', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.revoke(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/capture', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(await previews.capture(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/navigate', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(await previews.navigate(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/click', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(await previews.click(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/run', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(await previews.runSteps(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/previews/:id/script-runs', (c) => { const s = previews.getSession(c.req.param('id')); const projectId = c.req.query('projectId') ?? null; if (!s || (projectId && s.projectId !== projectId)) return c.json({ error: 'preview session not found in the explicit project' }, 404); return c.json({ runs: s.scriptRuns || [] }); });
  app.get('/api/v1/previews/:id/actions', (c) => { const s = previews.getSession(c.req.param('id')); const projectId = c.req.query('projectId') ?? null; if (!s || (projectId && s.projectId !== projectId)) return c.json({ error: 'preview session not found in the explicit project' }, 404); return c.json({ actions: previews.listActions(c.req.param('id')) }); });
  app.get('/api/v1/previews/:id/captures', (c) => { const s = previews.getSession(c.req.param('id')); const projectId = c.req.query('projectId') ?? null; if (!s || (projectId && s.projectId !== projectId)) return c.json({ error: 'preview session not found in the explicit project' }, 404); return c.json({ captures: previews.listCaptures(c.req.param('id')) }); });
  app.get('/api/v1/previews/captures/:cid/file', (c) => { const cap = previews.getCapture(c.req.param('cid')); const projectId = c.req.query('projectId'); if (!cap || !projectId || cap.project_id !== projectId) return c.json({ error: 'preview capture not found' }, 404); const abs = join(effectiveDataDir, cap.file_path); if (!existsSync(abs)) return c.json({ error: 'capture bytes missing on disk' }, 410); return new Response(readFileSync(abs), { headers: { 'content-type': 'image/png', 'cache-control': 'no-store' } }); });
  app.post('/api/v1/previews/captures/:cid/annotations', async (c) => { const body = await c.req.json().catch(() => ({})); const cap = previews.getCapture(c.req.param('cid')); if (!cap || (body.projectId && cap.project_id !== body.projectId)) return c.json({ error: 'preview capture not found in the explicit project' }, 404); try { return c.json(previews.addCaptureAnnotation(c.req.param('cid'), body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/annotations/:id/status', async (c) => { const body = await c.req.json().catch(() => ({})); const row = db.prepare('SELECT project_id FROM preview_annotations WHERE id = ?').get(c.req.param('id')); if (row && body.projectId && row.project_id !== body.projectId) return c.json({ error: 'preview annotation not found in the explicit project' }, 404); try { return c.json(previews.updateCaptureAnnotation(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.patch('/api/v1/previews/annotations/:id', async (c) => { const body = await c.req.json().catch(() => ({})); const row = db.prepare('SELECT project_id FROM preview_annotations WHERE id = ?').get(c.req.param('id')); if (row && body.projectId && row.project_id !== body.projectId) return c.json({ error: 'preview annotation not found in the explicit project' }, 404); try { return c.json(previews.editCaptureAnnotation(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.delete('/api/v1/previews/annotations/:id', (c) => { const row = db.prepare('SELECT project_id FROM preview_annotations WHERE id = ?').get(c.req.param('id')); const projectId = c.req.query('projectId'); if (row && projectId && row.project_id !== projectId) return c.json({ error: 'preview annotation not found in the explicit project' }, 404); try { return c.json(previews.deleteCaptureAnnotation(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/annotations/:id/action', async (c) => {
    const body = await c.req.json().catch(() => ({})); const ann = previews.getCaptureAnnotation(c.req.param('id'));
    if (!ann || (body.projectId && ann.projectId !== body.projectId)) return c.json({ error: 'preview annotation not found in the explicit project' }, 404);
    if (ann.actionItemId) return c.json({ error: 'annotation is already linked to an action item' }, 400);
    if (ann.status !== 'open') return c.json({ error: 'only open annotations can be converted to an action item' }, 400);
    const cap = previews.getCapture(ann.captureId);
    const coords = ann.xPercent == null ? 'general note' : `${ann.xPercent}%, ${ann.yPercent}%`;
    const detail = `Preview screenshot: ${cap?.url ?? 'unknown'}\nSeverity: ${ann.severity}\nLocation: ${coords}\n\n${ann.comment}`.slice(0, 4000);
    try {
      const actionItem = actionCenter.create({ projectId: ann.projectId, title: `Review preview note: ${ann.comment.slice(0, 120)}`, kind: 'review', detail, requestedBy: 'preview_annotation', options: ['fix', 'dismiss'] });
      const annotation = previews.linkCaptureAnnotationAction(ann.id, actionItem.id);
      return c.json({ annotation, actionItem }, 201);
    } catch (error) { return productError(c, error); }
  });

  // --- V5.0 Multi-Device Compute Network ---------------------------------------
  const denyWorker = (c, nodeId) => computeNetwork.verifyNodeToken(nodeId, c.req.header('x-compute-worker-token') ?? null) ? null : c.json({ error: 'compute worker token is missing or invalid' }, 401);
  app.get('/api/v1/compute/nodes', (c) => c.json({ nodes: computeNetwork.listNodes({ ownerUserId: bootstrap.owner.id }) }));
  app.post('/api/v1/compute/nodes', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(computeNetwork.registerNode({ ...body, ownerUserId: bootstrap.owner.id }), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/compute/nodes/:id', (c) => { const n = computeNetwork.getNode(c.req.param('id')); return n && n.ownerUserId === bootstrap.owner.id ? c.json(n) : c.json({ error: 'compute node not found' }, 404); });
  app.post('/api/v1/compute/nodes/:id/token', (c) => { const n = computeNetwork.getNode(c.req.param('id')); if (!n || n.ownerUserId !== bootstrap.owner.id) return c.json({ error: 'compute node not found' }, 404); try { return c.json(computeNetwork.rotateNodeToken(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/compute/nodes/:id/heartbeat', async (c) => { const denied = denyWorker(c, c.req.param('id')); if (denied) return denied; const body = await c.req.json().catch(() => ({})); try { return c.json(computeNetwork.heartbeatNode(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/compute/nodes/:id/status', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(computeNetwork.setNodeStatus(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/compute/leases', (c) => { const projectId = c.req.query('projectId') ?? null; if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404); return c.json({ leases: computeNetwork.listLeases({ projectId, nodeId: c.req.query('nodeId') ?? null, status: c.req.query('status') ?? null }) }); });
  app.post('/api/v1/compute/leases', async (c) => { const body = await c.req.json().catch(() => ({})); const denied = denyWorker(c, body.nodeId); if (denied) return denied; try { return c.json(computeNetwork.acquireLease(body.nodeId, body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/compute/leases/recover-expired', (c) => c.json(computeNetwork.recoverExpiredLeases()));
  app.post('/api/v1/compute/leases/:id/heartbeat', async (c) => { const body = await c.req.json().catch(() => ({})); const lease = computeNetwork.getLease(c.req.param('id')); if (lease) { const denied = denyWorker(c, lease.nodeId); if (denied) return denied; } try { return c.json(computeNetwork.renewLease(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/compute/leases/:id/release', async (c) => { const body = await c.req.json().catch(() => ({})); const lease = computeNetwork.getLease(c.req.param('id')); if (lease) { const denied = denyWorker(c, lease.nodeId); if (denied) return denied; } try { return c.json(computeNetwork.releaseLease(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  const ownerLease = (c) => {
    const lease = computeNetwork.getLease(c.req.param('id'));
    if (!lease) return null;
    const node = computeNetwork.getNode(lease.nodeId);
    return node && node.ownerUserId === bootstrap.owner.id ? lease : null;
  };
  // Worker-reported claim/receipt contract. The route never executes work;
  // worker token auth is mandatory and no workerToken is accepted from the URL.
  app.post('/api/v1/compute/leases/:id/claim', async (c) => {
    const denied = denyWorker(c, computeNetwork.getLease(c.req.param('id'))?.nodeId ?? null); if (denied) return denied;
    const body = await c.req.json().catch(() => ({}));
    if (body && typeof body === 'object' && Object.prototype.hasOwnProperty.call(body, 'workerToken')) return c.json({ error: 'workerToken must be supplied only in the x-compute-worker-token header' }, 400);
    try { return c.json(computeNetwork.claimLease(c.req.param('id'), { workerId: body?.workerId, workerToken: c.req.header('x-compute-worker-token') ?? null }), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/compute/leases/:id/receipt', async (c) => {
    const denied = denyWorker(c, computeNetwork.getLease(c.req.param('id'))?.nodeId ?? null); if (denied) return denied;
    const body = await c.req.json().catch(() => ({}));
    if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'receipt body must be an object' }, 400);
    if (Object.prototype.hasOwnProperty.call(body, 'workerToken')) return c.json({ error: 'workerToken must be supplied only in the x-compute-worker-token header' }, 400);
    try { return c.json(computeNetwork.submitLeaseReceipt(c.req.param('id'), { workerId: body.workerId, workerToken: c.req.header('x-compute-worker-token') ?? null, outcome: body.outcome, summary: body.summary, evidence: body.evidence, artifactRefs: body.artifactRefs, startedAt: body.startedAt, finishedAt: body.finishedAt }), 201); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/compute/receipts', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    const limit = c.req.query('limit') === undefined ? 100 : Number(c.req.query('limit'));
    try { return c.json({ receipts: computeNetwork.listLeaseReceipts({ projectId, nodeId: c.req.query('nodeId') ?? null, outcome: c.req.query('outcome') ?? null, limit }) }); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/compute/leases/:id/claim', (c) => { const lease = ownerLease(c); return lease ? c.json({ claim: computeNetwork.getLeaseClaim(lease.id) }) : c.json({ error: 'compute lease not found' }, 404); });
  app.get('/api/v1/compute/leases/:id/receipt', (c) => { const lease = ownerLease(c); return lease ? c.json({ receipt: computeNetwork.getLeaseReceipt(lease.id) }) : c.json({ error: 'compute lease not found' }, 404); });
  app.get('/api/v1/compute/summary', (c) => c.json(computeNetwork.summary({ ownerUserId: bootstrap.owner.id })));

  // --- V5.0 Commercial Readiness / editions & entitlements ----------------------
  app.get('/api/v1/commercial/templates', (c) => c.json({ templates: commercial.templateList() }));
  app.get('/api/v1/commercial/editions', (c) => c.json({ editions: commercial.listEditions({ tenantId: commercialTenantForRequest(c) }) }));
  app.post('/api/v1/commercial/editions', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const scope = eventScopeForRequest(c, body);
      if (!scope.ok) return authGateDeny(c, 400, 'authz/invalid-request', scope.error);
      const before = eventRowIdCeiling('commercial_events');
      const result = commercial.createEdition({
        ...body, actor: sessionActorForRequest(c) ?? 'owner', tenantId: commercialTenantForRequest(c),
      });
      stampCommercialEvents(c, before, scope);
      return c.json(result, 201);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/commercial/plan', (c) => c.json({ plan: commercial.getPlan(commercialTenantForRequest(c)) }));
  app.post('/api/v1/commercial/plan', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const scope = eventScopeForRequest(c, body);
      if (!scope.ok) return authGateDeny(c, 400, 'authz/invalid-request', scope.error);
      const actor = sessionActorForRequest(c);
      const before = eventRowIdCeiling('commercial_events');
      const result = commercial.assignPlan({
        ...body, ...(actor ? { assignedBy: actor } : {}), tenantId: commercialTenantForRequest(c),
      });
      stampCommercialEvents(c, before, scope);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/commercial/overview', (c) => {
    try {
      const overview = commercial.overview({ tenantId: commercialTenantForRequest(c) });
      // overview embeds the tenant event feed; for a session keep the same
      // account/org/project predicate as GET /commercial/events (never the
      // tenant-wide raw list, which could contain another account's events).
      if (c.get('authContext')) overview.events = commercialEventsForRequest(c);
      return c.json(overview);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/commercial/check', (c) => { try { return c.json(commercial.getPlanFeature(commercialTenantForRequest(c), c.req.query('featureKey'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/commercial/overrides', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const scope = eventScopeForRequest(c, body);
      if (!scope.ok) return authGateDeny(c, 400, 'authz/invalid-request', scope.error);
      const actor = sessionActorForRequest(c);
      const before = eventRowIdCeiling('commercial_events');
      const result = commercial.setOverride({
        ...body, ...(actor ? { actor } : {}), tenantId: commercialTenantForRequest(c),
      });
      stampCommercialEvents(c, before, scope);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/commercial/overrides/clear', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const scope = eventScopeForRequest(c, body);
      if (!scope.ok) return authGateDeny(c, 400, 'authz/invalid-request', scope.error);
      const actor = sessionActorForRequest(c);
      const before = eventRowIdCeiling('commercial_events');
      const result = commercial.clearOverride({
        ...body, ...(actor ? { actor } : {}), tenantId: commercialTenantForRequest(c),
      });
      stampCommercialEvents(c, before, scope);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/commercial/events', (c) => c.json({ events: commercialEventsForRequest(c) }));

  // --- PWA (spec §127: installable, offline-capable shell) ---
  app.get('/v3', (c) => c.html(renderV3Shell({ brand })));
  app.get('/app', (c) => c.redirect('/v3'));
  app.get('/v3/style.css', (c) => c.body(V3_STYLE, 200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache' }));
  app.get('/v3/client.js', (c) => c.body(V3_CLIENT, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));
  app.get('/v3/experienceRoute.js', (c) => c.body(V3_EXPERIENCE_ROUTE, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));
  app.get('/v3/sidebarModel.js', (c) => c.body(V3_SIDEBAR_MODEL, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));
  app.get('/v3/settingsRegistry.js', (c) => c.body(V3_SETTINGS_REGISTRY, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));
  app.get('/v3/shortcuts.js', (c) => c.body(V3_SHORTCUTS, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));
  app.get('/v3/pluginDiscover.js', (c) => c.body(V3_PLUGIN_DISCOVER, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));
  app.get('/v3/updateCenter.js', (c) => c.body(V3_UPDATE_CENTER, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));
  app.get('/v3/logoMotion.js', (c) => c.body(V3_LOGO_MOTION, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));

  // --- V7 D3 paired-device phone page (public static shell; own auth) ---------
  // No owner session cookie is read here. The page talks only to
  // /api/v1/remote-mobile/* with its own device credential. CSP forbids inline
  // scripts and third-party origins; the service worker only caches this shell.
  app.get('/remote', (c) => c.redirect('/remote/', 302));
  app.get('/remote/', (c) => c.html(REMOTE_MOBILE_HTML, 200, {
    'cache-control': 'no-cache',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  }));
  app.get('/remote/app.js', (c) => c.body(REMOTE_MOBILE_PAGE_JS, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));
  app.get('/remote/style.css', (c) => c.body(REMOTE_MOBILE_PAGE_CSS, 200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache' }));
  app.get('/remote/manifest.webmanifest', (c) => c.body(REMOTE_MOBILE_MANIFEST, 200, { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'no-cache' }));
  app.get('/remote/sw.js', (c) => c.body(REMOTE_MOBILE_SW, 200, {
    'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'service-worker-allowed': '/remote/',
  }));
  // V6.5 §5/6 bundled plugin icons. Static, data-free SVG served from the
  // generated manifest allowlist only (PLUGIN_ICON_FILES keys are manifest
  // basenames; a request filename is a Map lookup, never a filesystem path).
  app.get('/plugin-icons/:file', (c) => {
    const icon = PLUGIN_ICON_FILES.get(c.req.param('file'));
    if (!icon) return c.json({ error: 'not found' }, 404);
    const etag = `"sha256-${icon.sha256.slice(0, 32)}"`;
    const headers = {
      'content-type': 'image/svg+xml; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'content-security-policy': PLUGIN_ICON_CSP,
      'cache-control': PLUGIN_ICON_CACHE,
      'etag': etag,
    };
    const ifNoneMatch = c.req.header('if-none-match');
    if (ifNoneMatch && ifNoneMatch.split(',').map((value) => value.trim()).includes(etag)) {
      return c.body(null, 304, headers);
    }
    return c.body(icon.bytes, 200, headers);
  });
  app.get('/manifest.webmanifest', (c) => c.json({
    name: brand.appName,
    short_name: brand.appName,
    description: brand.tagline,
    start_url: '/',
    display: 'standalone',
    background_color: brand.colors.light.background,
    theme_color: brand.colors.light.accent,
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: '/assets/brand/favicon-32.png', sizes: '32x32', type: 'image/png' },
      { src: '/assets/brand/apple-touch-icon-180.png', sizes: '180x180', type: 'image/png' },
      { src: '/assets/brand/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/assets/brand/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/assets/brand/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/assets/brand/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }));

  for (const [route, asset] of branding.assets) {
    app.get(route, (c) => c.body(asset.bytes, 200, { 'content-type': asset.contentType, 'cache-control': 'no-cache' }));
  }
  // Locally exported minimal Godot Web scaffold artifacts (data dir only; no path traversal).
  app.get('/godot-web/:gameId/:file', (c) => {
    try { const gameId = c.req.param('gameId'); const file = c.req.param('file'); if (!/^gp_[A-Za-z0-9-]+$/.test(gameId) || !/^[A-Za-z0-9._-]+$/.test(file) || file === '..') return c.json({ error: 'not found' }, 404);
      const game = gameStudio.getGame(gameId); if (!game?.engineExportRef) return c.json({ error: 'Godot web export not found' }, 404); const base = resolve(effectiveDataDir, 'game-projects'); const dir = resolve(effectiveDataDir, game.engineExportRef); if (!(dir === base || dir.startsWith(base + sep))) return c.json({ error: 'not found' }, 404); const filePath = resolve(dir, file); if (!(filePath === dir || filePath.startsWith(dir + sep)) || !existsSync(filePath)) return c.json({ error: 'not found' }, 404);
      const ext = file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.js') ? 'text/javascript; charset=utf-8' : file.endsWith('.wasm') ? 'application/wasm' : file.endsWith('.png') ? 'image/png' : file.endsWith('.json') ? 'application/json' : 'application/octet-stream'; return c.body(readFileSync(filePath), 200, { 'content-type': ext, 'cache-control': 'no-store' });
    } catch { return c.json({ error: 'not found' }, 404); }
  });
  app.get('/reports/owner', (c) => {
    try { const count = (sql) => db.prepare(sql).get()?.c ?? 0; const counts = { projects: count('SELECT COUNT(*) c FROM projects'), games: gameStudio.listGames().length, activeLocalModels: count("SELECT COUNT(*) c FROM models WHERE source='ollama' AND lifecycle IN ('active','qualified')"), detectedEngines: gameStudio.listEngines().filter((e) => e.status !== 'not_detected').length, queuedPrompts: count("SELECT COUNT(*) c FROM prompt_runs WHERE status='queued'"), runningPrompts: count("SELECT COUNT(*) c FROM prompt_runs WHERE status='running'"), migrations: count('SELECT COUNT(*) c FROM schema_migrations') }; return c.body(renderOwnerReportHtml({ brand, counts, generatedAt: new Date().toISOString() }), 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); } catch (error) { return c.json({ error: error.message }, 400); }
  });
  app.get('/game', (c) => c.redirect('/game/', 302));
  const gameIconRoutes = { '/game/icon.svg': ['/icon.svg', 'image/svg+xml; charset=utf-8'], '/game/icon-192.png': ['/assets/brand/icon-192.png', 'image/png'], '/game/icon-512.png': ['/assets/brand/icon-512.png', 'image/png'] };
  for (const [gameRoute, [brandRoute, gameType]] of Object.entries(gameIconRoutes)) { const asset = branding.assets.get(brandRoute); if (!asset) throw new Error(`Game reference icon source missing: ${brandRoute}`); app.get(gameRoute, (c) => c.body(asset.bytes, 200, { 'content-type': gameType, 'cache-control': 'no-cache' })); }
  for (const [route, asset] of gameReference.files) {
    app.get(route, (c) => c.body(asset.bytes, 200, { 'content-type': asset.contentType, 'cache-control': 'no-cache' }));
  }

  app.get('/sw.js', (c) => c.text(`// Shall Control Center service worker — offline fallback, NETWORK-FIRST.
// The shell must never serve a stale UI: pages always try the network first and
// fall back to cache only when offline. Bump CACHE on every shell change.
const CACHE = 'shall-shell-v6-brand-53B-icons';
const ASSETS = ['/manifest.webmanifest', '/icon.svg', '/assets/brand/favicon-32.png', '/assets/brand/apple-touch-icon-180.png', '/assets/brand/icon-192.png', '/assets/brand/icon-512.png', '/assets/brand/icon-maskable-192.png', '/assets/brand/icon-maskable-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('shall-shell-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/')) return; // API calls always live — never serve stale state
  e.respondWith(fetch(e.request).then((res) => {
    if (e.request.method === 'GET' && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request).then((hit) => hit ?? caches.match('/'))));
});`, 200, { 'content-type': 'text/javascript' }));

  let scheduleTickTimer = null;
  if (autoStartScheduler) {
    scheduler.start();
    if (proactiveScheduler && proactiveScheduleInitiallyEnabled) proactiveScheduler.start();
    // Re-arm in-process "send now → next" watchers after a runtime restart. The
    // next marker is durable in prompt_runs.metadata_json; prompts without one
    // are unaffected, and a marker is cleared by the next real claim.
    for (const pending of db.prepare("SELECT id, project_id FROM prompt_runs WHERE status IN ('queued','waiting') AND json_extract(COALESCE(metadata_json,'{}'),'$.sendNowNext') IS NOT NULL").all()) {
      armRunNextWatcher(pending.id, pending.project_id);
    }
    // V6.6 B1 persistent schedules: one tick at startup catches up at most one
    // safe missed occurrence per schedule (a no-op when there are no due
    // occurrences) and then a light interval materializes due occurrences.
    // The service NEVER executes queued runs; no external write happens here.
    if (Number.isFinite(scheduleTickMs) && scheduleTickMs > 0) {
      const runScheduleTick = () => {
        try { schedules.tick(); } catch { /* never crash the runtime on a schedule tick */ }
        // V7 schedule executor is opt-in (autoRunSchedules, default OFF). Every
        // tick reconciles interrupted claims first, then consumes eligible
        // queued safe runs; external_write runs stay queued pending approval.
        if (autoRunSchedules === true) {
          try { scheduleExecutor.tick(); } catch { /* tick never throws, belt and braces */ }
        }
        // V7 C1 Night Shift executor is opt-in (autoRunNightShift, default
        // OFF). It only consumes an explicitly-started persisted session; a
        // stop/expiry is persisted before any checkpoint signal and no active
        // prompt is ever killed here.
        if (autoRunNightShift === true) {
          try { nightShiftExecutor.tick(); } catch { /* fail closed: controller state stays durable for retry */ }
        }
      };
      runScheduleTick();
      scheduleTickTimer = setInterval(runScheduleTick, Math.max(1000, Math.floor(scheduleTickMs)));
      scheduleTickTimer.unref?.();
    }
    // V7 B4: sample durable prompt heartbeats/progress for the advisory run
    // watchdog. The tick only reads prompt_runs and persists coordinator state;
    // it never kills, cancels or reassigns a worker.
    if (Number.isFinite(v7WatchdogTickMs) && v7WatchdogTickMs > 0) {
      const runV7WatchdogTick = () => {
        try { v7Runtime?.observeActivePromptRuns?.(); } catch { /* never crash a watchdog tick */ }
        // V7 C2 opt-in idle-model release rides the existing runtime tick. It
        // is a no-op unless SHALL_V7_HARDWARE_UNLOAD=1 (default OFF), and the
        // unload call is async/bounded inside v7Runtime (this tick never waits).
        if (v7HardwareUnloadFlag) {
          try { v7Runtime?.evaluateHardware?.(undefined, { releaseIdle: true }); } catch { /* result state is durable */ }
        }
      };
      v7WatchdogTimer = setInterval(runV7WatchdogTick, Math.max(1000, Math.floor(v7WatchdogTickMs)));
      v7WatchdogTimer.unref?.();
    }
  }
  return {
    app, db, identity, policy, approvals, devices, agentOrg, brand, bootstrap, scheduler, modelRelease, executor, workflow, knowledge, workspaceLifecycle,
    goals,
    schedules, scheduleTickTimer, scheduleExecutor,
    v7Runtime, v7WatchdogTimer, v7ContextBackup, v7Orchestration, v7RemoteRuntime, v7RemoteMobile, v7RoutingTeam, v7Lifecycle,
    nightShiftExecutor,
    emergencyControl,
    offlineOutbox,
    closeOfflineOutboxes,
    repairService,
    captureService,
    accountMigration,
    principalAuthz,
    resourceShareService,
    conversations, backlogs, progress, actionCenter, promptRevisions, plugins, artifacts, briefings, inbox,
    traceability, objectives, verification,
    proactive, proactiveScheduler, proactivePolicyRunner,
    gameStudio,
    gameBuilds,
    permissions,
    missions,
    reality,
    autopilot, sessionHandoffs, memory, specs, contextGraph, challenger, templates, modelEvolution, health, variants, syntheticUsers, outcomeEconomics, productIntelligence, designStudio, previews, computeNetwork, commercial,
  };
}
