// Vanthor — local runtime app (Hono).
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
  runAllowedCommand, captureWorkspaceSnapshot, validateAllowedArgv,
  listWorktrees, createIsolatedWorktree, releaseWorktree, WorktreeError,
  sampleResources, defaultRunner,
  parseToolSelectionInput, readToolSelection, validateToolSelection, toolSelectionsEqual,
  toolPolicyFromMetadata, describeToolPolicy,
} from '@shall/shall-execute';
import { AgentOrg } from '@shall/shall-agents';
import { DeviceService } from '@shall/shall-device'; import { verifyDeviceRequest, createDeviceReplayGuard } from '@shall/shall-remote';
import { loadBrand, DATA_DIR } from './brand.js';
import { loadBranding } from './branding.js';
import { loadGameReference } from './gameReference.js';
import { createResourceSchedulerProfile } from './resourceSchedulerAdapter.js';
import { createHostResourceFacts } from './hostResourceFacts.js';
import { createLiveHostFactsCache, LIVE_HOST_FACTS_DEFAULT_TTL_MS } from './liveHostFactsCache.js';
import { createV7Runtime, V7RuntimeError } from './v7Runtime.js';
import { createPromptQueueUseCases } from './promptQueueUseCases.js';
import { createPromptQueueRepository } from './promptQueueRepository.js';
import { createPromptQueuePresenter } from './promptQueuePresenter.js';
import { createPromptQueueOperations } from './promptQueueOperations.js';
import { createGoalPromptWorker } from './goalPromptWorker.js';
import { createGoalUseCases } from './goalUseCases.js';
import { registerGoalRoutes } from './goalRoutes.js'; import { registerGoalEvidenceGateRoutes } from './goalEvidenceGateRoutes.js';
import { registerMarketplaceRoutes } from './marketplaceRoutes.js';
import { registerPromptQueueRoutes } from './promptQueueRoutes.js'; import { createV7PromptSteerRuntime } from './promptSteerRuntime.js';
import { createMissionControlRepository } from './missionControlRepository.js';
import { createMissionControlUseCases } from './missionControlUseCases.js';
import { createMissionControlPresenter } from './missionControlPresenter.js';
import { registerApprovalRoutes, registerMissionControlRoutes } from './missionControlRoutes.js';
import { createV7ContextBackup } from './v7ContextBackup.js';
import {
  PROMPT_CONTEXT_LOCAL_DESTINATION, buildPromptContext, loadPromptContext,
  promptContextDestination, promptContextScope, promptCurrentRequirements,
} from './contextPrompt.js';
import { createV7Orchestration, V7_NIGHT_SHIFT_STATE_KEY, V7_NIGHT_SHIFT_ACTOR } from './v7Orchestration.js';
import { createV7RemoteRuntime, V7RemoteRuntimeError, v7CommandInboxPromptCommandId } from './v7RemoteRuntime.js';
import { createV7RemoteMobile, RemoteMobileError } from './remoteMobile.js';
import { createV7RoutingTeamRuntime } from './v7RoutingTeamRuntime.js'; import { registerAutoTeamExplainRoute } from './autoTeamExplain.js'; // B3-SLICE GET-only read-only Auto Team explain
import { registerV7RoutingTeamRoutes } from './v7RoutingTeamRoutes.js'; // APPJS-EXTRACTION-1: v7 routing/team registrar at the original sequence point
import { registerGameStudioRoutes } from './gameStudioRoutes.js'; // APPJS-EXTRACTION-2: game-studio registrar at the original sequence point
import { registerPreviewRoutes } from './previewRoutes.js'; // APPJS-EXTRACTION-3: previews registrar at the original sequence point
import { createV7LifecycleRuntime, v7LifecycleErrorStatus, V7LifecycleError, lifecycleLinkFromRun } from './lifecycleRuntime.js';
import { createV7LifecycleIntegration, v7IntegrationErrorStatus, LifecycleIntegrationError } from './lifecycleIntegration.js';
import {
  createLocalCIEvidenceStore, createLocalCIGateProvider, registerLocalCIEvidenceRoutes, resolveLocalCIMergeGateMode,
} from './localCIEvidenceStore.js';
import { createMergeTrainProviderSetup, registerMergeTrainReviewRoute, readMergeTrainBody } from './mergeTrainProviderRoutes.js';
import { createGlobalSwarmAdmissionRuntime, createPromptSwarmAdmissionGate, registerGlobalSwarmAdmissionRoutes, resolveGlobalSwarmAdmissionMode } from './globalSwarmAdmissionRuntime.js';
import { createV7EgressRuntime } from './egressRuntime.js';
import { outboxStorageFullHttpBody } from './v7OutboxHttpWiring.js';
import { createV7ExecutionPolicyRuntime } from './executionPolicyRuntime.js';
// V7.1 P0-09 stop / pause / drain / cancel / emergency runtime ledger. Durable
// v7.stopControl.state.v1 (workforce_settings, no migration) + DB claim gate.
import {
  createV7StopControlRuntime, v7StopControlErrorStatus,
  V7_STOP_CONTROL_EMERGENCY_IDEMPOTENCY_PREFIX,
} from './stopControlRuntime.js';
// V7.1 P0-02: ONE execution boundary facade composing policy + spending +
// egress with a single classification/destination snapshot and one decision.
import { createExecutionBoundaryFacade } from './executionBoundaryFacade.js';
// V7.1 P0-03/P0-11 boundary gate for previously unwrapped owner side effects.
import {
  createBoundarySinkGate, boundarySinkBlockedResponse as v7SinkBlocked,
  boundarySinkBodySha256 as v7SinkBodySha256, boundarySinkPluginOAuthDestination as v7PluginOAuthDestination,
  boundarySinkModelRegistryDestination as v7ModelRegistryDestination,
} from './boundarySinks.js';
import { runV7PluginActionWiring } from './v7PluginActionWiring.js';
import { proposalDecisionRequiresSinkGate } from './v7PermissionAdminWiring.js';
import {
  buildLifecycleResult, parseCommandText, copyWorkspaceForReview,
} from './lifecycleEvidence.js';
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
import { renderMarkdownSafe } from '@shall/shall-render'; import { registerRichResponseRoutes, RICH_RESPONSE_STATIC_PATHS, renderPromptOutputHtml } from './richResponseRoutes.js'; // V7-A1-06 SW-586 rich responses live wiring
import {
  ConversationService, BacklogService, ProgressService, ActionCenterService, PromptRevisionService,
  BriefingService, InboxService, TraceabilityService, ObjectiveService, VerificationService,
  ProactiveService, ProactiveScanScheduler, ProactivePolicyRunner, ProactiveWebhookDeliverer, ProactiveOsNotifier, MissionService, STATUS_CATEGORIES, ownerCategoryFor,
  RealityService,
  AutopilotService, SessionHandoffService, MemoryService, MEMORY_EXPORT_LIMITS, SpecService, ContextGraphService, ChallengerService, TemplateService, ModelEvolutionService, HealthService, VariantService, SyntheticUserService, OutcomeEconomicsService, ProductIntelligenceService, DesignStudioService, PreviewService, ComputeNetworkService, CommercialReadinessService, GameStudioService, PermissionService, GameBuildService, DEFAULT_WORKER_TOKEN_MAX_AGE_MS,
  GoalService, GoalError, criterionHash,
} from '@shall/shall-product';
// V6.6 B1 persistent schedules (migration 0067). Direct source import keeps the
// shared package index additive (same pattern as workspaceLifecycle/auth).
import {
  ScheduleService, ScheduleError,
} from '../../../packages/shall-product/src/schedules.js';
// V7 schedule executor: consumes queued safe schedule_runs into ordinary
// prompt_runs rows for the existing DurablePromptScheduler (opt-in wiring).
import { ScheduleExecutor } from './scheduleExecutor.js'; import { createScheduleRunNowHandler, createScheduleApprovalRequestHandler, createScheduleApprovalRevokeHandler, createScheduleRetryHandler } from './scheduleRunNowHttp.js';
import { NightShiftExecutor, buildNightShiftPromptText, nightShiftPromptTitle } from './nightShiftExecutor.js';
// V7.1 P0-04 unified spending authority runtime adapter (opt-in, DEFAULT OFF:
// SHALL_V7_UNIFIED_SPENDING=1). One durable SpendingAuthority for prompt,
// scheduler, retry and Night Shift reservations (state key
// v7.spending.state.v1, no migration).
import { createSpendingRuntime, SpendingRuntimeError, V7_LEGACY_BUDGET_SCOPE_KEYS } from './spendingRuntime.js';
// V7.1 P0-07 execution readiness runtime adapter (owner-only GET/recheck).
import { createExecutionReadinessRuntime, buildReadinessEffectiveConfig } from './readinessRuntime.js';
import { createV7ReadinessPolicy, v7HostReadinessObservation, v7AnnotateHardwareReport, v7BudgetReadinessFlag, readV7BudgetLimitState, v7ReadinessBackupObservation, readinessIso as v7ReadinessIso } from './v7ReadinessWiring.js';
import { createV7ReadinessHistory, createV7ReadinessHistoryRuntime } from './v7ReadinessHistory.js'; import { registerV7PowerRecoveryRoute } from './v7PowerRecoveryWiring.js'; import { registerV7ReliabilityDiagnosticsRoute } from './reliabilityDiagnostics.js'; import { registerV7GovernanceDiagnosticsRoute } from './governanceDiagnostics.js'; import { registerV7ContextGovernanceDiagnosticsRoute } from './contextGovernanceDiagnostics.js'; import { registerV7OwnerReadinessDiagnosticsRoute } from './ownerReadinessDiagnostics.js'; // V10 PWR-01/03/05/09 read-only owner route; B4 read-only reliability diagnostics; C1-SLICE read-only consolidated governance diagnostics; C3-SLICE read-only context provenance/revocation/redaction diagnostics; E4-SLICE owner-only read-only owner-readiness blocker diagnostics
// V10 H01/H06/H08 read-only local help backend (SW-324): versioned source →
// validateHelpBundle → cached in-memory helpCenter index → GET-only owner routes.
import { createHelpRuntime, registerHelpRoutes } from './helpRuntime.js';
// V7.1 P0-10 G1 (SW-428) — owner-only read-only release provenance route.
import { registerReleaseProvenanceRoute as registerReleaseRoute } from './releaseRoute.js';
import { registerV7ContextQualityRoute } from './v7ContextQualityWiring.js'; // V7.1 P1-08 read-only owner route
import { authorizeProjectHealthGate, registerV7ProjectHealthRoute } from './v7ProjectHealthWiring.js'; // V7.1 P1-08 SW-445 project read
import { authorizeProjectGraphGate, registerV7ProjectGraphRoute } from './v7ProjectGraphWiring.js'; // V7.1 P1-08 SW-531 graph read
import { registerV7PluginHealthRoute } from './v7PluginHealthWiring.js'; // V7.1 P1-06 SW-521 plugin health
import { registerV7QualificationEvidenceRoute } from './v7QualificationWiring.js'; // V10 QA-01 SW-357-F2 read-only evidence status
import { registerV7RestoreRoutes } from './v7RestoreWiring.js'; import { registerV7WorkspaceTreeRoutes } from './v7WorkspaceTreeWiring.js'; import { registerV7AccountSecurityRoutes } from './v7AccountSecurityWiring.js'; import { registerV7RecoveryDiagnosticsRoute } from './recoveryDiagnostics.js'; // V10 R02 SW-575 restore; V7-A1-06 workspace tree routes + /v3 modules; SW-592 owner-only account security runtime+UI
// V7.1 P0-12 durable qualification runtime around the pure qualificationRunner
// core (owner-only /api/v1/v7/qualification/* routes; ONE workforce_settings
// KV row v7.qualification.state.v1 — no migration).
import { createV7QualificationRuntime, QualificationRuntimeError, createQualificationBackgroundReadinessProbe } from './qualificationRuntime.js';
import { identityObservationFromAuthStatus } from '../../../packages/shall-product/src/executionReadiness.js';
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
import { UPDATE_CHANNELS } from '../../../packages/shall-product/src/updatePolicy.js'; import { createUpdateSigningGate } from './updateSigningGate.js';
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
// V6.3 Diagnose Vanthor — direct source import of the merged pure evaluator.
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

// VANTHOR installable identity (PWA + social + browser icons). The visual
// masters are owned by brand/vanthor (w702). This module only maps those
// canonical files to public routes; it never copies or regenerates artwork.
export const VANTHOR_IDENTITY = Object.freeze({
  name: 'Vanthor',
  remoteName: 'Vanthor Remote',
  description: 'Vanthor — The Unified AI Operating Platform',
  tagline: 'Intelligence. Under Your Command.',
  colors: Object.freeze({ dark: '#141614', light: '#F4F3EF' }),
  socialImage: '/assets/vanthor/social/og-1200x630.png',
});
// Public route -> canonical repository source (brand/vanthor/... -> /assets/vanthor/...).
// `compatRoute` is an interim serving fallback until the approved w702 masters
// land; it is never a second visual source once brand/vanthor exists.
export const VANTHOR_ASSET_ROUTES = Object.freeze({
  '/assets/vanthor/app-icons/pwa/icon-192.png': Object.freeze({ source: 'brand/vanthor/app-icons/pwa/icon-192.png', contentType: 'image/png', compatRoute: '/assets/brand/icon-192.png' }),
  '/assets/vanthor/app-icons/pwa/icon-512.png': Object.freeze({ source: 'brand/vanthor/app-icons/pwa/icon-512.png', contentType: 'image/png', compatRoute: '/assets/brand/icon-512.png' }),
  '/assets/vanthor/app-icons/pwa/maskable-192.png': Object.freeze({ source: 'brand/vanthor/app-icons/pwa/maskable-192.png', contentType: 'image/png', compatRoute: '/assets/brand/icon-maskable-192.png' }),
  '/assets/vanthor/app-icons/pwa/maskable-512.png': Object.freeze({ source: 'brand/vanthor/app-icons/pwa/maskable-512.png', contentType: 'image/png', compatRoute: '/assets/brand/icon-maskable-512.png' }),
  '/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png': Object.freeze({ source: 'brand/vanthor/app-icons/pwa/apple-touch-icon-180.png', contentType: 'image/png', compatRoute: '/assets/brand/apple-touch-icon-180.png' }),
  '/assets/vanthor/favicon/favicon.ico': Object.freeze({ source: 'brand/vanthor/favicon/favicon.ico', contentType: 'image/x-icon', compatRoute: '/assets/brand/favicon.ico' }),
  '/assets/vanthor/favicon/favicon-32.png': Object.freeze({ source: 'brand/vanthor/favicon/favicon-32.png', contentType: 'image/png', compatRoute: '/assets/brand/favicon-32.png' }),
  '/assets/vanthor/social/og-1200x630.png': Object.freeze({ source: 'brand/vanthor/social/og-1200x630.png', contentType: 'image/png', compatRoute: null }),
});
// Old browser asset URLs stay fetchable. They are registered below only when
// the branding module no longer publishes the legacy route itself.
export const VANTHOR_COMPAT_ALIASES = Object.freeze({
  '/assets/brand/icon-192.png': '/assets/vanthor/app-icons/pwa/icon-192.png',
  '/assets/brand/icon-512.png': '/assets/vanthor/app-icons/pwa/icon-512.png',
  '/assets/brand/icon-maskable-192.png': '/assets/vanthor/app-icons/pwa/maskable-192.png',
  '/assets/brand/icon-maskable-512.png': '/assets/vanthor/app-icons/pwa/maskable-512.png',
  '/assets/brand/apple-touch-icon-180.png': '/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png',
  '/assets/brand/favicon.ico': '/assets/vanthor/favicon/favicon.ico',
  '/assets/brand/favicon-32.png': '/assets/vanthor/favicon/favicon-32.png',
  '/favicon.ico': '/assets/vanthor/favicon/favicon.ico',
  '/favicon-32.png': '/assets/vanthor/favicon/favicon-32.png',
  '/apple-touch-icon.png': '/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png',
  '/apple-touch-icon-180.png': '/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png',
  '/icon-192.png': '/assets/vanthor/app-icons/pwa/icon-192.png',
  '/icon-512.png': '/assets/vanthor/app-icons/pwa/icon-512.png',
  '/icon-maskable-192.png': '/assets/vanthor/app-icons/pwa/maskable-192.png',
  '/icon-maskable-512.png': '/assets/vanthor/app-icons/pwa/maskable-512.png',
});
const VANTHOR_SW_ASSETS = Object.freeze([
  '/manifest.webmanifest',
  '/assets/vanthor/favicon/favicon-32.png',
  '/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png',
  '/assets/vanthor/app-icons/pwa/icon-192.png',
  '/assets/vanthor/app-icons/pwa/icon-512.png',
  '/assets/vanthor/app-icons/pwa/maskable-192.png',
  '/assets/vanthor/app-icons/pwa/maskable-512.png',
]);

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
// V6.3 Diagnose Vanthor — read-only runtime snapshot collector helpers.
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
  computeWorkerTokenMaxAgeMs = process.env.SHALL_COMPUTE_WORKER_TOKEN_MAX_AGE_MS === undefined ? DEFAULT_WORKER_TOKEN_MAX_AGE_MS : Number(process.env.SHALL_COMPUTE_WORKER_TOKEN_MAX_AGE_MS),
  proactiveOsSender = null,
  // V6.5 inline queue: short Undo window for a tombstoned waiting prompt and
  // the upper bound for waiting on a cooperative cancel acknowledgement.
  queueUndoWindowMs = process.env.SHALL_QUEUE_UNDO_MS === undefined ? 60_000 : Number(process.env.SHALL_QUEUE_UNDO_MS),
  queueCancelAckTimeoutMs = process.env.SHALL_QUEUE_CANCEL_ACK_MS === undefined ? 5_000 : Number(process.env.SHALL_QUEUE_CANCEL_ACK_MS),
  // V6.5 local adapter health/action seam (tests may inject adapters or tune
  // the bounded probe; production uses the real merged local adapters).
  pluginAdapters: pluginAdapterOverride = null, pluginActionHostMetadata = null,
  pluginHealthTimeoutMs = 2500,
  pluginHealthCacheTtlMs = 30_000, pluginHealthReceipts = null,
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
  v7Now = null, powerRecoveryInput = null, // V10 PWR-01/03/05/09: trusted server-owned facts for the read-only power-recovery route (absent default; never request-derived).
  v7HostResourceFacts = null,
  v7HardwareJobs = null,
  v7HardwareLoadedModels = null,
  v7HardwareProfile = process.env.SHALL_V7_HARDWARE_PROFILE ?? 'balanced', updateSigningTrust = null,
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
  // V7.1 P0-04 unified SpendingAuthority for every prompt dispatch + Night
  // Shift session budget. OPT-IN, DEFAULT OFF: when ON this gate replaces the
  // legacy v7 budget ledger prompt gate (never both, so one reservation per
  // attempt). See docs/implementation/workstreams/v7-p004-spending-runtime.md.
  v7UnifiedSpending = process.env.SHALL_V7_UNIFIED_SPENDING === '1',
  // V7 C2 hardware idle-model release executor. EXPLICIT opt-in, DEFAULT OFF:
  // only the pure evaluator's releaseIdleModelIds for proven-idle, Vanthor-owned
  // (allow-list) models are passed to the existing Ollama runtime client's
  // unloadModel(name) (warm eviction only) with a bounded timeout. See
  // docs/implementation/workstreams/v7-hardware-unload.md.
  // V7.1 P0-01 lifecycle coordinator dispatch-lease deadline (max time a
  // persisted task/review attempt may wait for the existing scheduler to claim
  // it before admission fails closed). Default 10 minutes.
  v7LifecycleLeaseMs = Number(process.env.SHALL_V7_LIFECYCLE_LEASE_MS ?? 600000),
  // V7.1 P0-05 lifecycle integration: writer-lease duration and an optional
  // synchronous real command runner seam (tests simulate a failing runner).
  v7IntegrationLeaseMs = Number(process.env.SHALL_V7_INTEGRATION_LEASE_MS ?? 600000),
  v7IntegrationRunCommand = null,
  // V7.1 P0-05 opt-in owner approval gate (default OFF); see v7-p005-integration-fixes.md.
  v7RequireIntegrationApproval = process.env.SHALL_V7_INTEGRATION_REQUIRE_APPROVAL === '1',
  // W787 Local CI merge gate: SAFE GOVERNED BY DEFAULT. `compat` is an
  // explicit, documented opt-out for legacy ungated-merge acceptance tests
  // only (option or SHALL_V7_LOCAL_CI_MERGE_GATE_MODE=compat). A governed
  // integration requires an owner PUT policy + exact-bound evidence.
  v7LocalCIMergeGateMode = undefined,
  // W805 — trusted SERVER-SIDE provider for the integration-queue merge train
  // runtime route (`POST /api/v1/v7/local-ci/merge-train/run`). Tests inject a
  // deterministic provider here; request data can never supply or override it.
  // Absent => the route fails closed with the exact missing producer list.
  v7MergeTrainProvider = null,
  // W808 — trusted server-side Local Merge Train CI suite configuration for
  // the REAL default provider. Supply the config object directly (tests/ops)
  // or a path via v7MergeTrainCiConfigPath / SHALL_V7_MERGE_TRAIN_CI_CONFIG.
  // Never request-supplied. No config => default provider stays null and the
  // W805 fail-closed provider_unconfigured behaviour is preserved.
  v7MergeTrainCiConfig = null,
  v7MergeTrainCiConfigPath = null,
  // P0-GLOBAL-SWARM-ADMISSION (W794): governed DEFAULT (8 incl Lead, 1 Lead-reserved seat); compat = legacy-tests-only opt-out (SHALL_V7_GLOBAL_SWARM_ADMISSION_MODE=compat).
  globalSwarmAdmissionMode = undefined,
  globalSwarmAdmissionOptions = null,
  globalSwarmAdmissionDeviceId = null,
  globalSwarmAdmissionService = null,
  globalSwarmAdmissionFactory = null,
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
  // V7.1 P0-11 runtime egress enforcement. OPT-IN and DEFAULT OFF so existing
  // provider/local-model tests and legacy deployments are unchanged unless the
  // owner persists egress state or the explicit opt-in flag is set. When ON,
  // the pure egressPolicy default is local-only (fail closed for every remote).
  v7EgressEnforcement = process.env.SHALL_V7_EGRESS_ENFORCEMENT === '1',
  v7EgressRegion = process.env.SHALL_V7_EGRESS_REGION ?? 'provider-default',
  // Test seam for the real proactive-webhook remote adapter only; when null
  // the guarded global fetch is used. Never supplied by an HTTP request.
  v7EgressWebhookFetch = null,
  // IMM-03 unified execution policy runtime: DEFAULT ON. The merged pure
  // executionPolicy core is enforced at prompt admission and again immediately
  // before dispatch/retry (and mobile); explicit opt-out SHALL_V7_EXECUTION_POLICY=0
  // (or this option false) restores the legacy transparent flow; an owner write
  // through /api/v1/v7/policy/* also activates the persisted state.
  v7ExecutionPolicy = !['0', 'false', 'off'].includes(String(process.env.SHALL_V7_EXECUTION_POLICY ?? '').trim().toLowerCase()),
  // IMM-03 execution boundary facade: DEFAULT ON (policy layer). Optional egress
  // and unified-spending layers stay opt-in; explicit SHALL_V7_BOUNDARY_FACADE=1
  // (or this option true) keeps the legacy all-three-runtimes meaning
  // (policy -> spending -> egress). Default-on uses the same ONE facade, one
  // classification snapshot, one decision per phase: docs/implementation/workstreams/imm03-policy-authority.md.
  v7BoundaryFacade = !['0', 'false', 'off'].includes(String(process.env.SHALL_V7_BOUNDARY_FACADE ?? '').trim().toLowerCase()),
  // V7.1 P0-12 real wall-time qualification runner. Auto-tick is OPT-IN and
  // DEFAULT OFF (SHALL_V7_QUALIFICATION_TICK=1 or this createApp option). It
  // runs ONLY inside the existing schedule tick timer — no new timer — and
  // never auto-starts a qualification plan.
  v7QualificationTick = process.env.SHALL_V7_QUALIFICATION_TICK === '1',
  // createApp-only pure policy override (defaults: 5m maxObservationGapMs,
  // 15m checkpointGraceMs, 5m maxReadinessAgeMs). Not an env or HTTP input.
  v7QualificationPolicy = null,
  // Optional current-build identifier for tick-time build-change detection.
  // The owner may also declare it on POST .../tick; absent => no build check.
  v7QualificationBuildId = process.env.SHALL_V7_QUALIFICATION_BUILD_ID ?? null,
  // V10 H01/H06 SW-324: test-only source-path override for the read-only help
  // runtime. Production and every HTTP request use the module-relative
  // docs/help/shall-help.v1.json path; request fields are never a path input.
  helpSourcePath = null, runtimeBuildInfo = null, v7ReleaseEvidenceGateMode = undefined,
} = {}) {
  // V7.1 P0-07 — capture the provenance of the six readiness flags ONCE, at
  // the moment the destructured option values (with their env-var defaults)
  // were evaluated. `arguments[0]` is the original options object, so we can
  // tell "caller supplied this createApp option" from "env default was used"
  // from "effective runtime default (option not supplied, env unset)".
  // This block must stay before any other createApp work.
  const v7ReadinessEnvAtCreate = Object.freeze({
    SHALL_V7_HARDWARE_ENFORCEMENT: process.env.SHALL_V7_HARDWARE_ENFORCEMENT ?? null,
    SHALL_V7_BUDGET_ENFORCEMENT: process.env.SHALL_V7_BUDGET_ENFORCEMENT ?? null,
    SHALL_V7_WATCHDOG_ADMISSION_BLOCK: process.env.SHALL_V7_WATCHDOG_ADMISSION_BLOCK ?? null,
    SHALL_NIGHT_SHIFT_EXECUTOR: process.env.SHALL_NIGHT_SHIFT_EXECUTOR ?? null,
    SHALL_V7_HARDWARE_UNLOAD: process.env.SHALL_V7_HARDWARE_UNLOAD ?? null,
    SHALL_V7_EGRESS_ENFORCEMENT: process.env.SHALL_V7_EGRESS_ENFORCEMENT ?? null,
    SHALL_V7_UNIFIED_SPENDING: process.env.SHALL_V7_UNIFIED_SPENDING ?? null,
  });
  const v7ReadinessSuppliedOptions = (() => {
    try {
      const raw = arguments[0];
      return new Set(raw && typeof raw === 'object' ? Object.keys(raw) : []);
    } catch { return new Set(); }
  })();
  const v7ReadinessCapturedAtMs = (() => {
    try {
      const raw = typeof v7Now === 'function' ? v7Now() : Date.now();
      const ms = raw instanceof Date ? raw.getTime() : Number(raw);
      return Number.isFinite(ms) ? ms : Date.now();
    } catch { return Date.now(); }
  })();
  const v7ReadinessCapturedAt = new Date(v7ReadinessCapturedAtMs).toISOString();
  // IMM-03: unified execution policy + boundary facade are ON by default; explicit opt-out restores the legacy flow (docs/implementation/workstreams/imm03-policy-authority.md). Egress + unified spending stay opt-in; explicit facade=true keeps the legacy all-three-on meaning.
  const v7Authority = (() => { const o = (() => { try { const r = arguments[0]; return r && typeof r === 'object' ? r : {}; } catch { return {}; } })(); const p = o.v7ExecutionPolicy !== undefined ? o.v7ExecutionPolicy === true : (process.env.SHALL_V7_EXECUTION_POLICY !== undefined && String(process.env.SHALL_V7_EXECUTION_POLICY).trim() !== '' ? v7ExecutionPolicy === true : null); const f = o.v7BoundaryFacade !== undefined ? o.v7BoundaryFacade === true : (process.env.SHALL_V7_BOUNDARY_FACADE !== undefined && String(process.env.SHALL_V7_BOUNDARY_FACADE).trim() !== '' ? v7BoundaryFacade === true : null); const policyOn = p !== null ? p : (f !== null ? f : true); const facadeOn = f !== null ? f : policyOn; return { policyExplicit: p, facadeExplicit: f, policyOn: facadeOn ? true : policyOn, facadeOn, explicitFacadeOn: f === true }; })();
  const v7BoundaryFacadeOn = v7Authority.facadeOn; const v7ExecutionPolicyOn = v7Authority.policyOn; const v7BoundaryFacadeExplicit = v7Authority.explicitFacadeOn;
  let v7Boundary = null;

  // Unit tests use an in-memory store; keep their attachment bytes in a
  // throw-away directory instead of writing into the real machine-local data.
  const effectiveDataDir = dataDir ?? (dbPath === ':memory:' ? mkdtempSync(join(tmpdir(), 'shall-app-')) : DATA_DIR);
  mkdirSync(effectiveDataDir, { recursive: true });
  const runtimeDataDir = resolve(effectiveDataDir);
  const databasePath = dbPath ?? join(effectiveDataDir, 'shall-control-center.db');
  const db = openStore(databasePath);
  migrate(db);
  // V7.1 P0-11 runtime egress state (workforce_settings, no migration). OFF
  // unless SHALL_V7_EGRESS_ENFORCEMENT=1 or the owner persists egress state.
  const v7Egress = createV7EgressRuntime({
    db,
    now: () => (typeof v7Now === 'function' ? v7Now() : Date.now()),
    enabled: v7EgressEnforcement === true || v7BoundaryFacadeExplicit,
    region: v7EgressRegion,
  });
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
  const approvals = new ApprovalService(db, { now: () => (typeof v7Now === 'function' ? v7Now() : Date.now()) });
  const knowledge = new KnowledgeService(db);
  const workflow = new WorkflowService(db);
  // V6.4 A09 env + V7.1 P0-11 egress final gate (wrapExecutor turns a denied attempt into the
  // existing visible `blocked` outcome; OFF is a transparent pass-through to the same runner).
  const v7ExecutionSpending = { current: null };
  const executor = v7Egress.wrapExecutor(new ExecutionService(db, policy, v7Egress.wrapProviderCliRunner(executionRunner ?? defaultRunner), {
    environmentTempRoot: join(runtimeDataDir, 'execution-env'), spending: v7ExecutionSpending,
  }));
  const agentOrg = new AgentOrg(db);
  const devices = new DeviceService(db); const deviceReplayGuard = createDeviceReplayGuard();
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
  const proactiveWebhook = new ProactiveWebhookDeliverer({
    db, proactive, allowlist: proactiveWebhookAllowlist, secret: proactiveWebhookSecret,
    // V7.1 P0-11: external webhook delivery is a real remote adapter boundary.
    // The guarded fetch evaluates the exact outbound body + destination as the
    // `telemetry` channel immediately before the real fetch; no-op when egress
    // enforcement is inactive.
    // V7.1 P0-02: when the boundary facade is ON the webhook remote adapter
    // goes through the facade module too (it delegates to the same egress
    // final gate on the exact body + destination). Lazy because the facade is
    // composed after this deliverer; when OFF the existing egress wrapper runs.
    fetchImpl: (url, init) => {
      const base = typeof v7EgressWebhookFetch === 'function' ? v7EgressWebhookFetch : globalThis.fetch;
      return v7BoundaryFacadeOn && v7Boundary
        ? v7Boundary.wrapWebhookFetch(base)(url, init)
        : v7Egress.wrapWebhookFetch(base)(url, init);
    },
    now: () => new Date(v7Egress.now()),
  });
  const proactiveOsNotifier = new ProactiveOsNotifier({ db, proactive, ...(typeof proactiveOsSender === 'function' ? { sender: proactiveOsSender } : {}) });
  const savedProactiveSchedule = db.prepare("SELECT * FROM proactive_scan_settings WHERE id = 'default'").get();
  const effectiveProactiveInterval = savedProactiveSchedule?.interval_ms ?? Number(proactiveScanIntervalMs);
  const proactiveScheduler = Number(effectiveProactiveInterval) > 0 ? new ProactiveScanScheduler({ service: proactive, db, intervalMs: Number(effectiveProactiveInterval) }) : null;
  const proactiveScheduleInitiallyEnabled = Boolean(savedProactiveSchedule?.enabled); // W683-F1/W581-F4: only an explicit persisted enabled=1 row arms the scanner; an absent row never falls back to interval>0 (fresh/rowless profiles start disabled; owner opts in via POST /api/v1/intelligence/scan/schedule, persisted enabled=1)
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
  const v7NowFn = typeof v7Now === 'function' ? v7Now : () => Date.now();
  // P0-GLOBAL-SWARM-ADMISSION (W794) — ONE durable GlobalSwarmAdmission on the
  // existing SQLite handle (lazy tables, no migration). Governed default: 8 incl
  // Lead + 1 Lead-reserved seat (so max 7 internal workers); compat opt-out above.
  const v7GlobalSwarmAdmissionMode = resolveGlobalSwarmAdmissionMode(globalSwarmAdmissionMode);
  const v7GlobalSwarmAdmissionRuntime = createGlobalSwarmAdmissionRuntime({
    db, mode: v7GlobalSwarmAdmissionMode, options: globalSwarmAdmissionOptions,
    deviceId: globalSwarmAdmissionDeviceId ?? undefined,
    admission: globalSwarmAdmissionService, factory: globalSwarmAdmissionFactory,
  });
  const v7GlobalSwarmAdmission = v7GlobalSwarmAdmissionRuntime.admission;
  const v7GlobalSwarmAdmissionDeviceId = v7GlobalSwarmAdmissionRuntime.deviceId;
  const permissions = new PermissionService(db, { now: () => new Date(v7NowFn()) });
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
  const ownerName = process.env.SHALL_OWNER_NAME || 'Vanthor';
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
    lateGraceMs: scheduleLateGraceMs, approvalService: approvals, recordApprovalContext: (approval, body, binding) => missionControlUseCases.recordApprovalContext(approval, body, binding),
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
  let v7Spending = null;
  let v7UnifiedSpendingOn = false;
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
    '/v3/style.css', '/v3/client.js', '/v3/experienceRoute.js', '/v3/sidebarModel.js', '/v3/workspaceTree.js', '/v3/workspaceTreeUi.js', '/v3/settingsRegistry.js',
    '/v3/shortcuts.js', '/v3/pluginDiscover.js', '/v3/updateCenter.js', '/v3/logoMotion.js', ...RICH_RESPONSE_STATIC_PATHS,
    '/game/icon.svg', '/game/icon-192.png', '/game/icon-512.png',
    ...branding.assets.keys(), ...Object.keys(VANTHOR_ASSET_ROUTES), ...Object.keys(VANTHOR_COMPAT_ALIASES), ...gameReference.files.keys(),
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

  // V7.1 P0-03 unified execution policy runtime adapter (additive, opt-in).
  // ONE workforce_settings row v7.executionPolicy.state.v1 with a sha256
  // integrity envelope; tampered state fails closed (503 owner routes, deny
  // evaluations). Owner writes are strictly instance-owner-only.
  const v7Policy = createV7ExecutionPolicyRuntime({
    db,
    now: () => (typeof v7Now === 'function' ? v7Now() : Date.now()),
    enabled: v7ExecutionPolicyOn === true || v7BoundaryFacadeOn,
    ownerUserId: bootstrap.owner.id,
    ownerAccountId: () => authInstanceOwnerAccountId(),
    authGateEnabled: () => authRouteGateEnabled,
    legacyFullAdminCompat: !(v7Authority.policyExplicit === true || v7Authority.facadeExplicit === true), nightShiftCompat: !(v7Authority.policyExplicit === true || v7Authority.facadeExplicit === true),
  }); if (v7Authority.policyExplicit !== true && v7Authority.facadeExplicit !== true && v7Policy.isEnforced() && !v7Policy._readRaw().present) { try { v7Policy.seedDefaultPolicyState(); } catch { /* fail closed at evaluation */ } }

  // ---------------------------------------------------------------------------
  // V7.1 P0-02 extraction: Mission Control / morning report / actionable
  // approvals. Composition only: SQL -> missionControlRepository.js, domain +
  // decoration + approval use cases -> missionControlUseCases.js, HTTP helpers
  // -> missionControlPresenter.js; route registrations live in
  // missionControlRoutes.js. The auth-gate adapter below is the single
  // remaining app.js seam for approval target authorization.
  // ---------------------------------------------------------------------------
  const missionControlRepository = createMissionControlRepository(db);
  const missionControlUseCases = createMissionControlUseCases({
    repository: missionControlRepository,
    approvals,
    checkApproval: (ctx, id) => principalAuthz.check(ctx, { type: 'approval', id, action: 'approve' }),
    accessibleApprovalIds: (ctx) => authzAccessibleIds(ctx, 'approval', 'read'),
    now: () => Date.now(),
    randomUUID,
  });
  const authzApprovalTargetRequire = (c, ctx, scope, scopeId, action = 'write') => {
    const decision = missionControlUseCases.approvalTargetAuthz({
      scope, scopeId, action,
      organizationIds: () => authzOrganizationIds(ctx),
      tenantId: ctx?.principal?.tenantId ?? null,
    });
    if (decision.deny) return authGateDeny(c, decision.deny.status, decision.deny.code, decision.deny.message);
    if (decision.check) return authzRequire(c, ctx, decision.check);
    return null;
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
    if (path === '/api/v1/emergency' || path.startsWith('/api/v1/emergency/')) return null; if (path === '/api/v1/workspace-tree' || path.startsWith('/api/v1/workspace-tree/')) { if (authIsInstanceOwner(ctx)) return null; return authGateDeny(c, 403, 'authz/route-not-wired', 'workspace tree is restricted to the instance owner'); } // emergency; workspace-tree: owner-only, and the store still authorizes every read/write (foreign scope 404)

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

    // ---- V10 H01/H06 read-only local help (SW-324) --------------------------
    // Static documentation bundled from the repo docs/help source only: no
    // workspace rows, no writes, no action execution. Every help route is
    // instance-owner-only and GET/HEAD-only; signed-out callers already got
    // 401 from the session gate above, and a different signed-in account gets
    // 403 here for the whole /api/v1/help prefix. Non-read methods fail closed.
    if (path === '/api/v1/help' || path.startsWith('/api/v1/help/')) {
      if (read && authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/forbidden', 'help is read-only and restricted to the instance owner');
    }

    // ---- V7.1 P0-10 G1 release provenance (owner-only, read-only) -----------
    // GET/HEAD only (the route module answers 405 for any other method). The
    // response is derived server-side; no request-supplied path or identity is
    // consulted. Signed-out callers already got 401 from the session gate.
    if (path === '/api/v1/v7/release/provenance') {
      if (authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/route-not-wired', 'release provenance is restricted to the instance owner');
    }

    // ---- W787 Local CI evidence / policy (owner-only) ---------------------
    if (path === '/api/v1/v7/local-ci' || path.startsWith('/api/v1/v7/local-ci/')) {
      if (authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/route-not-wired', 'Local CI evidence and merge policy are restricted to the instance owner');
    }

    // ---- P0-GLOBAL-SWARM-ADMISSION W794 (owner-only; 401 at gate, 403 here) ----
    if (path === '/api/v1/v7/swarm/admission' || path.startsWith('/api/v1/v7/swarm/admission/')) {
      if (authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/route-not-wired', 'global swarm admission is restricted to the instance owner');
    }

    // ---- V6.4 §9 U04 capture consent (explicit Finder/screenshot preview) ---
    // Every route stays behind the w67 session gate. Handlers re-authorize the
    // verified principal against w58 on the preview's own workspace (write for
    // preview/consent/state changes, read for lookups) and scope list/audit to
    // previews this account created. Do not fall through to the instance-owner
    // default deny, or an explicitly shared workspace member could never preview.
    if (path === '/api/v1/capture' || path.startsWith('/api/v1/capture/')) return null; if (path === '/api/v1/marketplace' || path.startsWith('/api/v1/marketplace/')) return null; // V8 marketplace: handlers re-derive actor + per-resource visibility from the verified session (never query/body)

    // ---- V5 Managed Preview / Computer Use (explicit owner-only) -----------
    // Preview sessions expose browser control, screenshot capture and review
    // annotations. They are instance-owner-only: preview rows carry no account
    // ownership column and the runtime has no authenticated agent principal,
    // so every signed-in non-owner is refused HERE instead of relying on the
    // generic instance-owner fallthrough at the end of this function. Owner
    // sessions (local UI or remote through the same first-party session
    // cookie) keep working. Agent-labelled operations (actor !== 'owner') are
    // still checked per session by PreviewService.assertAgentCanOperate.
    // Signed-out callers were already refused 401 by the session gate above.
    if (path === '/api/v1/previews' || path.startsWith('/api/v1/previews/')) {
      if (ctx && ctx.kind === 'session' && authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/previews-owner-only',
        'managed previews and browser control are restricted to the instance owner');
    }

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
    // Schedules have no w58 resource type of their own: read access is derived
    // from the owning workspace/project. List/preview scope comes from the
    // explicit query/body ids; by-id routes resolve the persisted row and
    // authorize its project (or workspace) with read. Mutations are owner-only
    // in ScheduleService (fixed 403 schedules/owner-only; non-members keep 404).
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
      // Route gate keeps the w58 action rule; an owner-only mutation is then re-checked in ScheduleService.
      const action = read ? 'read' : (method === 'DELETE' || sub === 'delete' ? 'delete' : 'write');
      const target = scheduleRow.project_id != null ? { type: 'project', id: scheduleRow.project_id, action } : { type: 'workspace', id: scheduleRow.workspace_id, action };
      const denied = authzRequire(c, ctx, target);
      if (denied) return (!read && principalAuthz.check(ctx, { ...target, action: 'read' }).allowed === true) ? authGateDeny(c, 403, 'schedules/owner-only', 'only the schedule owner may change this schedule', { details: { scheduleId } }) : denied;
      // A readable but non-writable non-owner gets the fixed 403 above; a writer is re-checked by
      // ScheduleService owner_user_id for update/pause/resume/skip/delete (run-now/approval-request already do).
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
    const v7HealthGate = authorizeProjectHealthGate(c, ctx, authzRequire);
    if (v7HealthGate !== undefined) return v7HealthGate;
    const v7GraphGate = authorizeProjectGraphGate(c, ctx, authzRequire); if (v7GraphGate !== undefined) return v7GraphGate;
    // Everything not explicitly wired above keeps legacy behaviour ONLY for the
    // DB instance owner account. Other signed-in accounts fail closed instead
    // of silently executing handlers that still reference bootstrap.owner.
    if (authIsInstanceOwner(ctx)) return null;
    return authGateDeny(c, 403, 'authz/route-not-wired', 'this route is restricted to the instance owner until per-principal authorization is wired');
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
      if (!isPublicPath && !(c.req.method === 'POST' && /^\/api\/v1\/devices\/[^/]+\/heartbeat$/.test(path) && c.req.header('x-device-id') && c.req.header('x-device-timestamp') && c.req.header('x-device-signature'))) {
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
              status, code: error?.code ?? 'session/invalid',
              message: status === 401 ? 'not signed in' : (error?.message ?? 'authentication failed'),
              ...(status === 403 ? (() => { const terminal = accountSecurityTerminalForError(error); return terminal ? { accountTerminal: true, lifecycleState: terminal } : {}; })() : {}),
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
            return authGateDeny(c, sessionFailure.status, sessionFailure.code, sessionFailure.message, sessionFailure.accountTerminal ? { accountTerminal: true, lifecycleState: sessionFailure.lifecycleState } : {});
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

  // V10 H01/H06/H08 SW-324 — read-only local help backend. The source path is
  // derived inside helpRuntime.js from its own module file (never from a
  // request); helpSourcePath exists only as an explicit createApp test seam.
  // Load/index is lazy and cached in memory for this process; there is no TTL
  // and no file watch. Missing/corrupt source stays structured 503, never a crash.
  const helpRuntime = createHelpRuntime({ sourcePath: helpSourcePath });
  registerHelpRoutes(app, helpRuntime);

  // V4: the calm Claude-inspired conversation workspace is the primary product.
  // The original dashboard remains reachable at /classic for compatibility.
  app.get('/', (c) => c.html(renderV3Shell({ brand })));
  app.get('/classic', (c) => c.html(renderShell({ brand, bootstrap })));

  app.get('/api/v1/brand', (c) => c.json(brand));

  // Single source for the health identity used by both the route and the
  // read-only diagnostics collector. /api/v1/health's additive dataProfile is
  // the loopback profile identity for Diagnose Vanthor (no secrets/content).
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
  const accountSecurityTerminalForError = (error) => { try { const accountId = error?.details?.accountId; if (typeof accountId !== 'string' || !accountId) return null; const row = db.prepare('SELECT lifecycle_state FROM shall_account_security_state WHERE account_id = ?').get(accountId); return row && (row.lifecycle_state === 'revoked' || row.lifecycle_state === 'deleted') ? row.lifecycle_state : null; } catch { return null; } };
  // --- V6.4 §4/§5 auth routes (Google OIDC → first-party revocable session) ----
  // Every identity fact is derived from a verified ID token plus DB rows; no
  // request-supplied owner/role header is consulted (global rejection above).
  // Limit: these routes issue and revoke sessions but do NOT yet re-gate the
  // legacy bootstrap-owner data routes (full per-resource isolation is pending).
  app.get('/api/v1/auth/status', (c) => {
    authNoStore(c);
    let signedIn = false;
    let locked = false; let terminalInfo = null;
    const token = getCookie(c, AUTH_SESSION_COOKIE);
    if (token) {
      try { accountMigration.resolveSession(token); signedIn = true; }
      catch (error) {
        signedIn = false; { const terminal = accountSecurityTerminalForError(error); if (terminal) terminalInfo = { accountTerminal: true, lifecycleState: terminal }; }
        // A server-confirmed lock (revocation reason 'locked') is reported so a
        // client can tell "locked, re-auth required" from an ordinary sign-out.
        locked = authIsLockedSessionRow(authSessionRowByToken(token));
      }
    }
    return locked
      ? c.json({ configured: authConfigured, testMode: authTestMode, signedIn, locked: true, reauthRequired: true })
      : c.json({ configured: authConfigured, testMode: authTestMode, signedIn, ...(terminalInfo || {}) });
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
      // W613-F1: a terminal lifecycle keeps its (dead) session cookie so a
      // later /auth/status or page reload still shows the honest revoked/deleted
      // terminal landing. The terminal fields are server-derived from the
      // failed session's account id + persisted ledger state (never request
      // input), mirror /auth/status, and never return a principal/session or
      // resurrect the account.
      const terminal = accountSecurityTerminalForError(error);
      if (terminal) return c.json({ error: 'not signed in', code: error.code, accountTerminal: true, lifecycleState: terminal }, 401);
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
    if (v7BoundaryFacadeOn) { const bootstrapScope = v7BoundarySinks.isBootstrapOpen(); const projectGate = await v7SinkGate(c, { kind: 'project_create', operationKey: `${bootstrapScope ? 'bootstrap:' : ''}project-create:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'internal', destination: { id: 'local:project', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/projects', workspaceId: ws, nameSha256: v7SinkBodySha256(String(body.name ?? '')), bodySha256: v7SinkBodySha256(body) }, workspaceId: ws, ...(bootstrapScope ? { scope: 'bootstrap' } : {}) }); if (!projectGate.allowed) return v7SinkBlocked(c, projectGate); }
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
    if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'project_workspace_move', operationKey: `project-workspace-move:${id}:${target.workspace.id}`, classification: 'internal', destination: { id: 'local:project', locality: 'local' }, details: { version: 1, route: 'PATCH /api/v1/projects/:id/workspace', projectId: id, fromWorkspaceId: previousWorkspaceId, toWorkspaceId: target.workspace.id } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const bootstrapScope = v7BoundarySinks.isBootstrapOpen(); const gate = await v7SinkGate(c, { kind: 'workspace_create', operationKey: `${bootstrapScope ? 'bootstrap:' : ''}workspace-create:${v7SinkBodySha256(body).slice(0, 24)}`, ...(bootstrapScope ? { scope: 'bootstrap' } : {}), classification: 'internal', destination: { id: 'local:workspace', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/workspaces', organizationId: typeof body?.organizationId === 'string' ? body.organizationId.slice(0, 120) : null, nameSha256: v7SinkBodySha256(String(body?.name ?? '')), bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'workspace_update', operationKey: `workspace-update:${workspaceId}:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'internal', destination: { id: 'local:workspace', locality: 'local' }, details: { version: 1, route: 'PATCH /api/v1/workspaces/:id', workspaceId, nameSha256: v7SinkBodySha256(String(body?.name ?? '')), bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
      return c.json({ workspace: workspaceLifecycle.update({ ownerId: ownerIdForRequest(c), workspaceId, name: body?.name }) });
    } catch (error) { return workspaceError(c, error); }
  });

  const workspaceAction = (method) => async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const workspaceId = workspaceRouteId(c, body);
    if (!workspaceId) return c.json({ error: 'workspaceId in the request must match the workspace in the path' }, 400);
    try {
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: method === 'setDefault' ? 'workspace_set_default' : `workspace_${method}`, operationKey: `workspace-action:${method}:${workspaceId}`, classification: 'internal', destination: { id: 'local:workspace', locality: 'local' }, details: { version: 1, route: `POST /api/v1/workspaces/:id/${method === 'setDefault' ? 'default' : method}`, workspaceId, action: method } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'workspace_delete', operationKey: `workspace-delete:${workspaceId}:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'confidential', destination: { id: 'local:workspace', locality: 'local' }, details: { version: 1, route: 'DELETE /api/v1/workspaces/:id', workspaceId, bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'share_create', operationKey: `share-create:${actorAccountId}:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'confidential', destination: { id: 'local:shares', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/shares', resourceType: typeof body.resourceType === 'string' ? body.resourceType.slice(0, 64) : null, resourceId: typeof body.resourceId === 'string' ? body.resourceId.slice(0, 200) : null, actions: Array.isArray(body.actions) ? body.actions.filter((entry) => typeof entry === 'string').slice(0, 20) : [], bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const shareId = c.req.param('id'); const gate = await v7SinkGate(c, { kind: 'share_revoke', operationKey: `share-revoke:${shareId}`, classification: 'internal', destination: { id: 'local:shares', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/shares/:id/revoke', shareId, reasonSha256: v7SinkBodySha256(String(body.reason ?? '')) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'device_pairing_token_create', operationKey: `device-pairing-token:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'confidential', destination: { id: 'local:devices', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/devices/pairing', labelSha256: v7SinkBodySha256(String(body?.label ?? '')), permissionProfile: typeof body?.permissionProfile === 'string' ? body.permissionProfile.slice(0, 64) : null, bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
      // Pairing always binds to the verified session user (ownerIdForRequest
      // equals bootstrap.owner.id when auth is unconfigured).
      return c.json(devices.createPairingToken({ userId: ownerIdForRequest(c), label: body.label ?? null, permissionProfile: body.permissionProfile ?? 'operator' }), 201);
    } catch (error) { return c.json({ error: error.message }, 400); }
  });

  app.post('/api/v1/devices/enroll', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'device_enroll', operationKey: `device-enroll:${v7SinkBodySha256(String(body?.code ?? '')).slice(0, 24)}`, classification: 'confidential', destination: { id: 'local:devices', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/devices/enroll', codeSha256: v7SinkBodySha256(String(body?.code ?? '')), deviceSha256: v7SinkBodySha256({ name: body?.name ?? null, os: body?.os ?? null, arch: body?.arch ?? null, agentVersion: body?.agentVersion ?? null }) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
      const result = devices.enroll({ code: body.code, name: body.name, os: body.os, arch: body.arch, agentVersion: body.agentVersion, publicKeyPem: body.publicKeyPem ?? null });
      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  app.post('/api/v1/devices/:id/heartbeat', async (c) => {
    const rawBody = await c.req.text(); let body = {}; try { body = rawBody.trim() ? JSON.parse(rawBody) : {}; } catch { return c.json({ error: 'invalid JSON body' }, 400); }
    const verified = verifyDeviceRequest(db, { deviceId: c.req.header('x-device-id'), signature: c.req.header('x-device-signature'), timestamp: c.req.header('x-device-timestamp'), method: c.req.method, path: c.req.path, body: rawBody, replayGuard: deviceReplayGuard });
    if (!verified.ok) return c.json({ error: `device auth failed: ${verified.reason}` }, 401);
    if (verified.deviceId !== c.req.param('id')) return c.json({ error: 'device auth failed: signed device does not match this heartbeat' }, 401);
    // Device signature (method/path/timestamp/sha256(body)) verified above; the replay guard consumed it once.
    try { return c.json(devices.heartbeat({ deviceId: c.req.param('id'), state: body.state, telemetry: body.telemetry })); } catch (err) { return c.json({ error: err.message }, 403); }
  });

  app.post('/api/v1/devices/:id/revoke', async (c) => {
    try {
      if (v7BoundaryFacadeOn) { const deviceId = c.req.param('id'); const gate = await v7SinkGate(c, { kind: 'device_revoke', operationKey: `device-revoke:${deviceId}`, classification: 'internal', destination: { id: 'local:devices', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/devices/:id/revoke', deviceId } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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

  // V7.1 P0-02: actionable approval inbox + decision routes moved to
  // missionControlRoutes.js (registerApprovalRoutes). The central auth gate
  // above still authorizes POST bodies through authzApprovalTargetRequire and
  // decisions through principalAuthz before this handler runs.
  registerApprovalRoutes(app, { useCases: missionControlUseCases, actorFor: ownerIdForRequest });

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
    // V6.4 §O02: opt-in ownership marker + busy tracking for Vanthor's own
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

  // V7.1 P0-03 final pre-side-effect execution policy gate. Called with the
  // exact destination resolved by routing right before a model / provider /
  // local coding agent call. The pure decision is re-evaluated with fresh DB
  // facts; a valid approval is consumed once (persisted) BEFORE the call runs.
  // Returns null when allowed, or a blocked worker outcome.
  const v7PolicyFinalGate = (run, destination) => {
    const viaBoundaryFacade = Boolean(v7BoundaryFacadeOn && v7Boundary && typeof v7Boundary.isEnforced === 'function' && v7Boundary.isEnforced());
    if (!viaBoundaryFacade && (!v7Policy || typeof v7Policy.isEnforced !== 'function' || !v7Policy.isEnforced())) return null;
    let result;
    try {
      // V7.1 P0-02: when the facade is ON it resolves the ONE classification
      // snapshot, evaluates policy at the real destination, consumes an exact
      // approval once and registers the same classification for the egress
      // final gate on the exact outgoing payload bytes.
      result = viaBoundaryFacade
        ? v7Boundary.authorizePromptSideEffect(run, destination)
        : v7Policy.evaluatePromptDispatch(run, { phase: 'side_effect', destination });
    }
    catch (error) {
      result = { allowed: false, code: error?.code ?? 'execution_policy/evaluation_failed',
        reasons: [{ code: error?.code ?? 'execution_policy/evaluation_failed', message: error?.message ?? 'execution policy evaluation failed' }] };
    }
    if (result && result.allowed === true) return null;
    const code = result?.code ?? 'execution_policy/denied';
    const message = result?.reasons?.[0]?.message ?? 'blocked by execution policy';
    pushStep(run.id, 'Execution policy', `blocked before side effect (${code}): ${message}`.slice(0, 1000));
    return {
      status: 'blocked',
      error: `execution policy blocked dispatch (${code}): ${message}`.slice(0, 1000),
      code,
      executionPolicy: result?.publicDecision ?? null,
    };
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
      const lifecycleLink = lifecycleLinkFromRun(run);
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

      // V7.1 P0-01 / P0-08 — lifecycle review prompts are accepted only from a
      // real local evidence pass, never from conversational model text. The
      // reviewer observes a fresh copy of the authorized workspace in its own
      // context: artifact hashes over actual bytes + real exit codes from the
      // predeclared test commands. Its verdict is derived from those
      // observations alone (missing evidence becomes a defect finding).
      if (run.mode === 'review') {
        const lifecycleLink = lifecycleLinkFromRun(run);
        if (lifecycleLink && v7Lifecycle) {
          if (lifecycleLink.phase !== 'review') {
            return { status: 'blocked', error: 'lifecycle review prompt is not bound to a review phase', code: 'lifecycle/stale-attempt' };
          }
          let reviewDoc;
          try { reviewDoc = v7Lifecycle.getRun(lifecycleLink.runId); }
          catch (error) { return { status: 'blocked', error: error?.message ?? 'lifecycle state unavailable', code: error?.code ?? 'lifecycle/state-unavailable' }; }
          const criteria = [];
          for (const task of Array.isArray(reviewDoc?.tasks) ? reviewDoc.tasks : []) {
            for (const criterion of Array.isArray(task.acceptanceCriteria) ? task.acceptanceCriteria : []) {
              criteria.push({ ...criterion, taskId: task.id });
            }
          }
          let reviewTarget;
          try { reviewTarget = resolveExecutionDirectory(db, ctx); }
          catch (error) {
            if (error instanceof ExecutionContextError) return { status: 'blocked', error: error.message, code: error.code };
            throw error;
          }
          const reviewEnv = buildExecutionEnvironment(ctx, {
            mode: executionEnvironmentMode,
            tempRoot: join(runtimeDataDir, 'execution-env'),
          });
          ensureExecutionEnvironment(reviewEnv);
          const reviewDir = mkdtempSync(join(tmpdir(), 'shall-lc-review-'));
          try {
            copyWorkspaceForReview(reviewTarget.directory, reviewDir);
            const v7ReviewPolicyBlocked = v7PolicyFinalGate(run, { id: 'local:review', locality: 'local' });
            if (v7ReviewPolicyBlocked) return v7ReviewPolicyBlocked;
            const reviewReceipts = [];
            const executed = new Set();
            const timeoutMs = Math.min(120_000, Math.max(1_000, Number(ctx.executionPolicy?.timeoutMs) || 120_000));
            for (const criterion of criteria) {
              const verification = criterion?.verification;
              if (!verification || verification.type !== 'test') continue;
              const argv = parseCommandText(verification.command);
              if (!argv) continue; // no declared executable check → no receipt possible
              const key = argv.join('\u0000');
              if (executed.has(key)) continue;
              try { validateAllowedArgv(argv); } catch { continue; }
              executed.add(key);
              if (cancelled()) return { status: 'cancelled', error: 'cancelled by owner' };
              const result = await runAllowedCommand(argv, {
                cwd: reviewDir, timeoutMs, signal: runSignal,
                ...(reviewEnv?.env ? { env: reviewEnv.env } : {}),
              });
              reviewReceipts.push({
                argv, exitCode: result.exitCode, durationMs: result.durationMs ?? null,
                timedOut: Boolean(result.timedOut), cancelled: Boolean(result.cancelled),
                outputSha256: createHash('sha256').update(String(result.output ?? ''), 'utf8').digest('hex'),
              });
              pushStep(run.id, 'Lifecycle review check', `${argv.join(' ')} exited ${result.exitCode}`);
              if (result.cancelled || cancelled()) return { status: 'cancelled', error: 'cancelled by owner' };
            }
            if (cancelled()) return { status: 'cancelled', error: 'cancelled by owner' };
            const lifecycleResult = buildLifecycleResult({
              link: lifecycleLink, criteria, root: reviewDir,
              changedFiles: [], commandReceipts: reviewReceipts, review: true,
            });
            pushStep(run.id, 'Lifecycle review evidence', `${lifecycleResult.evidence.artifacts.length} artifact hash(es) · ${lifecycleResult.evidence.tests.length} test receipt(s) · verdict ${lifecycleResult.verdict}`);
            return {
              status: 'completed',
              output: `Local lifecycle review: ${lifecycleResult.verdict} (${lifecycleResult.evidence.tests.length} test receipt(s), ${lifecycleResult.evidence.artifacts.length} artifact hash(es) observed).`,
              model: 'local-deterministic-acceptance-checker',
              provider: 'local-evidence-review',
              lifecycleResult,
            };
          } finally {
            try { rmSync(reviewDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
          }
        }
      }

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
          { role: 'system', content: `You are ${brand.appName}, a local-first engineering assistant. Answer clearly and concisely. This is conversation mode: do not claim to have changed files or executed commands.` + (approvedMemory?.text ?? '') + promptContextText },
          { role: 'user', content: `Mode: ${run.mode}\n\n${run.prompt_text}` },
        ];
        const v7ChatPolicyBlocked = v7PolicyFinalGate(run, { id: 'local:ollama', locality: 'local' });
        if (v7ChatPolicyBlocked) return v7ChatPolicyBlocked;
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
        const v7ProviderPolicyBlocked = v7PolicyFinalGate(run, { id: `provider_cli:${kind}`, locality: 'remote', providerId: `provider_cli:${kind}` });
        if (v7ProviderPolicyBlocked) {
          moveWorkItem(run.id, wiId, 'blocked', `Execution policy blocked dispatch (${v7ProviderPolicyBlocked.code}); no provider was called.`);
          return v7ProviderPolicyBlocked;
        }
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
          // V7.1 P0-11: an egress-denied provider attempt is a visible blocked
          // outcome (not a provider failure) and never reached the runner.
          if (result.egress && typeof result.egress === 'object') {
            const egressCode = typeof result.egress.code === 'string' ? result.egress.code : 'egress_runtime/denied';
            const egressClass = typeof result.egress.classification === 'string' ? result.egress.classification : 'unknown';
            const egressChannel = typeof result.egress.channel === 'string' ? result.egress.channel : 'dispatch';
            pushStep(run.id, 'Egress blocked', `${egressCode} · classification ${egressClass} · channel ${egressChannel}`.slice(0, 1000));
            moveWorkItem(run.id, wiId, 'blocked', `Egress policy blocked remote dispatch (${egressCode}); no remote provider was called.`);
            return { status: 'blocked', error: result.reason, provider: kind, code: egressCode, egress: result.egress };
          }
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
      // V7.1 P0-01 / P0-08 — lifecycle attempts capture the real command
      // receipts of this run (run_command tool calls + harness verification)
      // through the same allowlisted runner the agent already uses. Non-
      // lifecycle prompts keep the exact previous construction.
      const lifecycleReceipts = [];
      let lifecycleCommandRunner = null;
      if (lifecycleLink && v7Lifecycle && !codingAgentOverride) {
        lifecycleCommandRunner = async (argv, opts) => {
          const result = await runAllowedCommand(argv, opts);
          try {
            lifecycleReceipts.push({
              argv: Array.isArray(argv) ? argv.map(String) : [],
              exitCode: result.exitCode,
              durationMs: result.durationMs ?? null,
              timedOut: Boolean(result.timedOut),
              cancelled: Boolean(result.cancelled),
              outputSha256: createHash('sha256').update(String(result.output ?? ''), 'utf8').digest('hex'),
            });
          } catch { /* receipt capture must never change command behaviour */ }
          return result;
        };
      }
      const v7AgentPolicyBlocked = v7PolicyFinalGate(run, { id: 'local:coding', locality: 'local' });
      if (v7AgentPolicyBlocked) {
        moveWorkItem(run.id, wiId, 'blocked', `Execution policy blocked dispatch (${v7AgentPolicyBlocked.code}); no coding agent was started.`);
        return v7AgentPolicyBlocked;
      }
      const agent = codingAgentOverride ?? new LocalCodingAgent({
        modelCall,
        ...(lifecycleCommandRunner ? { commandRunner: lifecycleCommandRunner } : {}),
      });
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
      // V7.1 P0-01 / P0-08 — derive objective lifecycle evidence from what this
      // attempt actually did: SHA-256 of the real changed/created files inside
      // the canonical authorized workspace (secret-like paths/content are
      // skipped) and the real command exit codes captured above. Model text
      // and self-declared fields are never read as evidence.
      let lifecycleResult = null;
      if (lifecycleLink && codingAgentOverride && agentResult?.lifecycleResult
        && typeof agentResult.lifecycleResult === 'object') {
        // Explicit injected agent seam (tests): an override may return its own
        // lifecycleResult; the runtime still applies the stale-attempt binding
        // and criterion evidence checks to it.
        lifecycleResult = agentResult.lifecycleResult;
      }
      if (lifecycleLink && v7Lifecycle && !codingAgentOverride) {
        try {
          const lcDoc = v7Lifecycle.getRun(lifecycleLink.runId);
          const lcTask = (lcDoc.tasks ?? []).find((t) => t.id === lifecycleLink.taskId) ?? null;
          const lcCriteria = Array.isArray(lcTask?.acceptanceCriteria)
            ? lcTask.acceptanceCriteria.map((c) => ({ ...c, taskId: lcTask.id })) : [];
          let lcChangedFiles = Array.isArray(agentResult.changedFiles) ? agentResult.changedFiles : [];
          if (!lcChangedFiles.length) {
            try { lcChangedFiles = captureWorkspaceSnapshot(target.directory).changedFiles; } catch { /* leave evidence empty */ }
          }
          lifecycleResult = buildLifecycleResult({
            link: lifecycleLink, criteria: lcCriteria, root: target.directory,
            changedFiles: lcChangedFiles, commandReceipts: lifecycleReceipts, review: false,
          });
          pushStep(run.id, 'Lifecycle evidence', `${lifecycleResult.evidence.artifacts.length} artifact hash(es) · ${lifecycleResult.evidence.tests.length} test receipt(s) from this attempt`);
        } catch (error) {
          lifecycleResult = null;
          pushStep(run.id, 'Lifecycle evidence', `collection failed: ${String(error?.message ?? error).slice(0, 400)}`);
        }
      }
      if (agentResult.status === 'cancelled' || cancelled()) {
        moveWorkItem(run.id, wiId, 'cancelled', 'Cancelled by owner during local coding-agent execution');
        return { status: 'cancelled', error: 'cancelled by owner', model: modelId, output: printable };
      }
      if (agentResult.status === 'verified') {
        moveWorkItem(run.id, wiId, 'testing', { verification: agentResult.verification, changedFiles: agentResult.changedFiles, contextHash: ctx.contextHash });
        pushStep(run.id, 'Verified implementation', `${agentResult.changedFiles.length} file(s) changed · ${agentResult.verification.command?.join(' ')} exited 0`);
        collab.publish({ type: 'AGENT_BLOCKED', projectId: run.project_id, workItemId: wiId, actorKind: 'system', payload: { reason: 'implementation verified by tests; independent review still required' } });
        return { status: 'completed', output: printable, model: modelId, capacity: decision.capacity, ...(lifecycleResult ? { lifecycleResult } : {}) };
      }
      // A lifecycle attempt can still produce real evidence when the coding
      // agent's own finish gate does not pass (e.g. the seeded failing test):
      // the outcome is completed with that evidence so the lifecycle runtime
      // records the unmet criterion and independent review raises a finding.
      // No evidence at all keeps the original failure/waiting outcome.
      if (lifecycleLink && lifecycleResult
        && (lifecycleResult.evidence.tests.length + lifecycleResult.evidence.artifacts.length) > 0) {
        moveWorkItem(run.id, wiId, 'testing', {
          verification: agentResult.verification ?? null, changedFiles: agentResult.changedFiles ?? [],
          contextHash: ctx.contextHash, verified: false,
        });
        pushStep(run.id, 'Lifecycle evidence recorded', 'the agent finish gate did not pass; objective evidence awaits independent review');
        collab.publish({ type: 'AGENT_BLOCKED', projectId: run.project_id, workItemId: wiId, actorKind: 'system', payload: { reason: 'implementation evidence recorded; independent review still required' } });
        return { status: 'completed', output: printable, model: modelId, capacity: decision.capacity, lifecycleResult };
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
  // explicitly loaded/used through Vanthor's own Ollama paths. Running models not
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
  // HTTP auth adapter (kept in app.js): verified session actor, else the legacy bootstrap owner.
  const goalActorFor = (c) => c?.get?.('authContext')?.principal?.userId ?? GOAL_ACTOR;
  // Goal-aware worker wrapper: the single place where a claimed prompt is
  // checked against its attached Goals and consumes Goal dispatch rounds.
  // V7.1 P0-02: the admission/outcome gate now lives in goalPromptWorker.js;
  // this thin app.js seam keeps the existing scheduler wiring + static markers
  // and is assigned below once the queue/Goal adapters are composed.
  let goalPromptWorker = null;
  const goalAwarePromptWorker = async (run, ctx, innerWorker) => {
    return goalPromptWorker(run, ctx, innerWorker);
  };
  const { worker: injectedPromptWorker, ...schedulerRestOptions } = schedulerOptions ?? {};
  const promptWorker = typeof injectedPromptWorker === 'function' ? injectedPromptWorker : runPromptRun;
  // V7.1 P0-01: assigned after the V7 routing/team runtime below; the scheduler
  // worker closure only reads it at claim/outcome time (after initialization).
  let v7Lifecycle = null;
  // V7.1 P0-01/P0-05 integration adapter (set after the lifecycle runtime).
  let v7Integration = null;
  const scheduler = new DurablePromptScheduler({
    db, worker: (run, ctx) => goalAwarePromptWorker(run, ctx, promptWorker),
    concurrency: Number(process.env.SHALL_PROMPT_CONCURRENCY ?? 2),
    perProjectConcurrency: Number(process.env.SHALL_PROJECT_CONCURRENCY ?? 1),
    pollMs: Number(process.env.SHALL_PROMPT_POLL_MS ?? 500),
    ...(resourceAwareEnvPolicy ? { resourcePolicy: resourceAwareEnvPolicy } : {}),
    ...(resourceProfileAware ? { resourceProfile: resourceProfileAware } : {}),
    ...schedulerRestOptions,
  });
  // P0-GLOBAL-SWARM-ADMISSION (W794): governed gate for goalPromptWorker (null in
  // compat); deferRetry stores the bounded delay in prompt_runs.scheduled_for.
  const v7SwarmAdmissionGate = v7GlobalSwarmAdmissionMode === 'governed'
    ? createPromptSwarmAdmissionGate({
      admission: v7GlobalSwarmAdmission,
      deviceId: v7GlobalSwarmAdmissionDeviceId,
      deferRetry: (run, delayMs) => {
        let nowMs = Number(v7NowFn());
        if (typeof scheduler?.now === 'function') {
          try { const s = Number(scheduler.now()); if (Number.isFinite(s)) nowMs = s; } catch { /* use app clock */ }
        }
        if (!Number.isFinite(nowMs)) nowMs = Date.now();
        const until = new Date(nowMs + Math.max(1, Math.floor(Number(delayMs) || 1))).toISOString();
        const changed = db.prepare("UPDATE prompt_runs SET scheduled_for = ?, updated_at = ? WHERE id = ? AND status = 'running'")
          .run(until, new Date(nowMs).toISOString(), run.id);
        return Number(changed.changes ?? 0) === 1;
      },
    })
    : null;
  // -------------------------------------------------------------------------
  // V7.1 P0-09 — stop / pause / drain / cancel / emergency runtime ledger.
  // ONE workforce_settings row v7.stopControl.state.v1 (sha256 tamper-evident,
  // no migration) owned by the pure StopControlController; an additive
  // stop_control_gates projection + prompt_runs triggers block claims in the
  // unmodified DurablePromptScheduler. Tasks are registered/outcomes reported
  // by the scheduler worker wrapper below; cancel signals are cooperative
  // scheduler.cancel() calls (no OS process kill). Admission also consults the
  // existing EmergencyControlService stop flag (one hold, never two).
  // -------------------------------------------------------------------------
  const v7StopControl = createV7StopControlRuntime({
    db,
    now: () => (typeof v7Now === 'function' ? v7Now() : Date.now()),
    ownerUserId: bootstrap.owner.id,
    ownerAccountId: () => authInstanceOwnerAccountId(),
    authGateEnabled: () => authRouteGateEnabled,
    scheduler,
    emergencyControl,
  });
  // -------------------------------------------------------------------------
  // V7.1 P0-01 — prompt queue use cases (extracted from this closure).
  // app.js remains the composition root: it builds the queue use cases once
  // with explicit dependencies and keeps HTTP/auth adapters around them.
  // -------------------------------------------------------------------------
  // Durable recovery seams: the paused-goal `goalHold` metadata and the
  // `sendNowNext` marker are persisted/consumed by promptQueueUseCases.js
  // (moved with the queue use cases); the scheduler still claims/reconciles
  // both on start and the worker still reads them at claim time.
  const promptQueueRepository = createPromptQueueRepository({ db });
  const promptQueue = createPromptQueueUseCases({
    repository: promptQueueRepository, db, goals, GoalError, scheduler, bootstrap, readToolSelection,
    pickConversationModel, emergencyControl, pushStep,
    queueUndoWindowMs, queueCancelAckTimeoutMs,
    createExecutionContext, persistExecutionContext, principalExecutionBasis,
  });
  const {
    GOAL_ACTOR, runActorId, QUEUE_UNDO_WINDOW_MS, QUEUE_CANCEL_ACK_TIMEOUT_MS,
    QUEUE_COMMAND_PREFIX, QUEUE_GROOM_TS, queueNowIso, queueSleep,
    parseJsonLoose, promptMeta, promptMetaJson, promptToolSelectionView,
    QueueError, queueFail, immediateTransaction,
    queueTombstonePresent, queueCounts, dedupeBlockers, goalAttachmentRowsForPrompt,
    goalSummariesForRun, promptGoalFields, promptModelBinding, manualApprovalBlockers,
    promptDependencyBlockers, goalGateBlockersForRun, emergencyDispatchBlockers, promptDispatchBlockers,
    promptHoldBlockers, withHoldMetadata, holdMetadataForBlockers, holdQueuedPromptForBlockers,
    holdQueuedPromptsForGoal, releaseGoalHeldPrompts, queueCommandRead, queueCommandWrite,
    queueStableString, queueCommandFingerprint, queueCommandReplay,
    restoreGroomedPrompt, groomPromptRow, attemptImmediateClaim,
    queueLaneStatus, laneBusyReasons, promptQueuePositions,
  } = promptQueue;

  // V7.1 P0-02/P0-09 — goal-aware prompt worker admission/outcome gate moved
  // to goalPromptWorker.js. app.js injects every dependency explicitly: the
  // queue use-case helpers, Goal authority, the audit step writer, and live
  // getters for the V7 runtime/spending/policy/lifecycle bindings assigned
  // later in createApp (before scheduler.start()).
  goalPromptWorker = createGoalPromptWorker({
    readPromptRun: promptQueueRepository.promptById,
    queue: {
      restoreGroomedPrompt, promptDispatchBlockers, holdMetadataForBlockers,
      goalAttachmentRowsForPrompt, runActorId,
    },
    goals, GoalError, pushStep,
    // P0-GLOBAL-SWARM-ADMISSION (W794): null only in the explicit compat opt-out.
    swarmAdmission: v7SwarmAdmissionGate,
    live: {
      runtime: () => v7Runtime,
      spending: () => v7Spending,
      unifiedSpendingOn: () => v7UnifiedSpendingOn,
      boundary: () => v7Boundary,
      boundaryFacadeOn: () => v7BoundaryFacadeOn,
      policy: () => v7Policy,
      lifecycle: () => v7Lifecycle,
    },
    budget: {
      legacyBudgetGuard: () => v7LegacyBudgetGuard(),
      holdPromptForSpending: (run, decision) => v7HoldPromptForSpending(run, decision),
      holdPromptForBudget: (run, decision) => v7HoldPromptForBudget(run, decision),
      clearPromptSpendingHold: (run) => v7ClearPromptSpendingHold(run),
      spendingMutated: () => v7SpendingMutated(),
    },
  });
  // V7.1 P0-02 — HTTP response shaping lives in the presenter adapter, not in
  // the use cases. productError is defined later in createApp; resolve lazily.
  const promptQueuePresenter = createPromptQueuePresenter({
    QueueError, GoalError,
    get productError() { return productError; },
    get authzErrorResponse() { return authzErrorResponse; },
  });
  const v7PromptSteer = createV7PromptSteerRuntime({ db, stopControl: v7StopControl, ownerUserId: bootstrap.owner.id, isInstanceOwner: authIsInstanceOwner, now: v7NowFn, recordStep: pushStep });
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
      commandId, v7ExecutionPolicy: { device: { kind: 'server' } }, // IMM-03: trusted server-materialized device fact (admission route overwrites caller metadata with its own server-derived marker)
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
  const v7HostFactsInjected = typeof v7HostResourceFacts === 'function';
  const v7BaseHostFacts = createHostResourceFacts({ ttlMs: 0, now: v7NowFn });
  // F1 (SW-401): the real host facts must be a live TTL cache read on EVERY
  // evaluateHardware() call — the inner probe cache is disabled so the outer
  // 5 s TTL owns refresh and failures never reuse old snapshots as fresh.
  const v7HostFactsCache = v7HostFactsInjected ? null : createLiveHostFactsCache({
    now: v7NowFn,
    ttlMs: LIVE_HOST_FACTS_DEFAULT_TTL_MS,
    probe: () => {
      const sample = sampleResources({ now: v7NowFn });
      const probed = v7BaseHostFacts({ sample });
      let cpuModel = null;
      try { cpuModel = osCpus?.()?.[0]?.model ?? null; } catch { cpuModel = null; }
      return { ...sample, ...probed, host: { ...(probed.host ?? sample.host ?? {}), ...(cpuModel ? { cpuModel } : {}), os: `${process.platform} ${process.arch}` } };
    },
  });
  let v7LastHostFactsSnapshot = null;
  const v7CachedHostFacts = () => {
    const snapshot = v7HostFactsCache.read();
    v7LastHostFactsSnapshot = snapshot;
    return snapshot.fresh === true ? snapshot.facts : {};
  };
  const v7LiveHostFacts = v7HostFactsInjected ? v7HostResourceFacts : v7CachedHostFacts;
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

  // V7.1 P0-04 unified SpendingAuthority runtime (ONE durable authority for
  // prompt/scheduler/retry/Night Shift reservations). Opt-in, DEFAULT OFF:
  // when v7UnifiedSpending is false this adapter is read/config-only and the
  // legacy v7 budget gate (if opted in) is unchanged. The state row is written
  // lazily on the first mutation (never at boot) so a flag-off runtime leaves
  // workforce_settings untouched. State is tamper-evident (sha256 envelope)
  // and reloaded here at boot; a tampered/unreadable row fails closed (503 on
  // routes, prompt budget gate holds instead of dispatching).
  v7UnifiedSpendingOn = v7UnifiedSpending === true || v7BoundaryFacadeExplicit;
  v7Spending = createSpendingRuntime({
    db,
    now: v7NowFn,
    ownerUserId: bootstrap.owner.id,
    currency: v7BudgetCurrency,
    timezone: v7BudgetTimezone,
    estimator: typeof v7PromptCostEstimator === 'function' ? v7PromptCostEstimator : null,
    actual: typeof v7PromptCostActual === 'function' ? v7PromptCostActual : null,
    enabled: v7UnifiedSpendingOn,
  });

  // ---- V7.1 P0-04 re-baseline: ONE spending authority when unified is ON ----
  // While SHALL_V7_UNIFIED_SPENDING=1 the legacy /api/v1/v7/budget/* routes must
  // not create a second cap in v7.runtime.state.v1 (the unified prompt gate
  // never consults it). Config writes are translated into unified budget nodes
  // (same id + hierarchy path) and reads are projected from the unified state.
  // Mutations that only make sense for the legacy ledger hold model are
  // refused with an actionable code (no silent acceptance); pre-existing legacy
  // limits that were never handed to the unified authority fail closed at
  // claim time (legacy_budget_limit_unmigrated) until the owner removes them.
  const v7LegacyBudgetRead = () => {
    try {
      const limits = v7Runtime.budget.limits().limits;
      return { ok: true, limits: Array.isArray(limits) ? limits : [], error: null };
    } catch (error) {
      return { ok: false, limits: [], error: error?.message ?? String(error) };
    }
  };
  const v7LegacyBudgetGuard = () => {
    if (v7UnifiedSpendingOn !== true || !v7Spending) return null;
    const legacy = v7LegacyBudgetRead();
    if (!legacy.ok) {
      return { allowed: false, code: 'legacy_budget_state_unreadable',
        reason: `the legacy v7 budget state could not be read (${legacy.error}); refusing to dispatch without proving no unmigrated legacy cap exists` };
    }
    if (legacy.limits.length > 0) {
      return { allowed: false, code: 'legacy_budget_limit_unmigrated',
        reason: `${legacy.limits.length} legacy v7 budget limit(s) remain in v7.runtime.state.v1 and are not enforced by the unified SpendingAuthority; re-create them via POST /api/v1/v7/budget/limits (or /api/v1/v7/spending/budgets), then DELETE each legacy id listed in GET /api/v1/v7/budget/limits (unmigratedLegacyLimits)` };
    }
    return null;
  };
  v7ExecutionSpending.current = v7UnifiedSpendingOn ? { spending: v7Spending, legacyBudgetGuard: v7LegacyBudgetGuard } : null;
  const v7LegacyBudgetRefuse = (c, route, use = null, note = null) => {
    const hint = use ? ` Use ${use}.` : '';
    const more = note ? ` ${note}` : '';
    return c.json({
      error: `legacy ${route} is not accepted while SHALL_V7_UNIFIED_SPENDING=1: the unified SpendingAuthority is the ONE budget authority; no legacy ledger state was changed.${hint}${more}`,
      code: 'v7/budget-authority-unified',
      authority: 'unified',
      route,
      ...(use ? { use } : {}),
      ...(note ? { note } : {}),
    }, 409);
  };

  // V7.1 P0-02 execution boundary facade (opt-in, DEFAULT OFF). When ON it is
  // the ONE caller of policy + spending + egress for the prompt, mobile, Night
  // Shift and direct /api/v1/execute work-item boundaries: one classification
  // snapshot, one decision per phase, one reservation, one approval
  // consumption. The app's legacy per-layer gates below are skipped.
  if (v7BoundaryFacadeOn) {
    v7Boundary = createExecutionBoundaryFacade({
      db,
      policy: v7Policy,
      spending: v7Spending,
      egress: v7Egress,
      enabled: true,
      legacyBudgetGuard: v7LegacyBudgetGuard,
      now: () => (typeof v7Now === 'function' ? v7Now() : Date.now()),
    });
    if (typeof v7Egress.setBoundaryClassificationResolver === 'function') {
      v7Egress.setBoundaryClassificationResolver(({ context, promptRun }) => v7Boundary.classificationForEgress(context, promptRun));
    }
  }

  // V7.1 P0-03/P0-11 boundary sinks (additive, same facade). These owner
  // side-effect routes were previously unwrapped. `gate()` is a transparent
  // no-op while the facade flag is OFF and drives the SAME final policy gate
  // (exact-digest approval consumed once + one classification snapshot) and,
  // for remote destinations, egress's shared final gate before the effect.
  const v7BoundarySinks = createBoundarySinkGate({
    db,
    boundary: v7Boundary,
    enabled: v7BoundaryFacadeExplicit, // IMM-03: legacy owner-global sink gates stay OPT-IN (project-less fresh-DB setup has no scope); prompt admission/claim/side-effect stay default-on through the same facade
    now: () => (typeof v7Now === 'function' ? v7Now() : Date.now()),
    ownerUserId: bootstrap.owner.id,
    defaultWorkspaceId: bootstrap.workspaceId ?? (db.prepare(`SELECT w.id FROM workspaces w JOIN organizations o ON o.id = w.org_id JOIN org_members m ON m.org_id = o.id WHERE m.user_id = ? ORDER BY w.created_at ASC, w.id ASC LIMIT 1`).get(bootstrap.owner.id)?.id ?? null),
  });
  const v7SinkGate = (c, input) => v7BoundarySinks.gate({ authContext: c.get('authContext') ?? null, ...input });
  const v7KnowledgeSink = (c, kind, operationKey, scope, details) => v7SinkGate(c, { kind, operationKey, projectId: scope.projectId, classification: db.prepare('SELECT classification FROM knowledge_records WHERE id = ? AND project_id = ?').get(String(details.recordId ?? ''), scope.projectId)?.classification ?? 'internal', destination: { id: 'local:knowledge', locality: 'local' }, details: { version: 1, ...details } });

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
  registerV7RestoreRoutes(app, { db, liveDataDir: runtimeDataDir, databasePath: databasePath === ':memory:' ? null : databasePath, now: v7NowFn, isOwner: authIsInstanceOwner }); registerV7WorkspaceTreeRoutes(app, { db, ownerUserId: bootstrap.owner.id, now: v7NowFn }); registerRichResponseRoutes(app); registerV7AccountSecurityRoutes(app, { db, isOwner: authIsInstanceOwner, now: v7NowFn }); registerV7RecoveryDiagnosticsRoute(app, { db, now: v7NowFn }); // V10 R02 SW-592 (SW-585 owner-only account security routes): no public path; central session gate 401 + owner-only 403 fallthrough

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
      // V7.1 P0-02: a Night Shift-materialized prompt is UNATTENDED work on the
      // night_shift boundary. Without these server-stamped markers its
      // claim/dispatch was evaluated as an ordinary supervised agent attempt.
      // The execution policy runtime reads them and applies the unattended
      // protections / forbidden actions (fail closed until those protections
      // are wired to runtime evidence).
      executionPolicy: { unattended: true },
      v7ExecutionBoundary: { boundary: 'night_shift', source: 'night_shift_materializer' }, v7ExecutionPolicy: { device: { kind: 'server' } },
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
        // V7.1 P0-04: the owner-confirmed task estimate + session currency
        // let the unified SpendingAuthority gate scope/reserve the linked
        // prompt with the session's overnight_session budget node.
        estimatedMaxMinor: Number.isSafeInteger(task.estimatedMaxMinor) ? task.estimatedMaxMinor : null,
        currency: session.currency ?? null,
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

  // V7.1 P0-04: when unified spending is ON, the Night Shift controller gets
  // its actual cost from the SAME SpendingAuthority receipt that settled the
  // prompt (never an independently guessed number); unknown stays unknown.
  const v7NightShiftSpendingActual = (typeof v7NightShiftActualCost === 'function' || v7UnifiedSpendingOn)
    ? (input) => {
      if (typeof v7NightShiftActualCost === 'function') {
        const value = v7NightShiftActualCost(input);
        if (value !== null && value !== undefined) return value;
      }
      if (v7UnifiedSpendingOn && v7Spending) {
        try {
          const settled = v7Spending.settledPromptCost(input?.prompt?.id);
          if (settled?.known === true && Number.isSafeInteger(settled.amountMinor) && settled.amountMinor >= 0) {
            return settled.amountMinor;
          }
        } catch { /* unknown stays unknown */ }
      }
      return null;
    }
    : null;
  const nightShiftExecutor = new NightShiftExecutor({
    db, scheduler,
    clock: v7NowFn,
    stateKey: V7_NIGHT_SHIFT_STATE_KEY,
    actor: V7_NIGHT_SHIFT_ACTOR,
    authorizedActors: [V7_NIGHT_SHIFT_ACTOR],
    materializePrompt: materializeNightShiftPrompt,
    actualCostMinor: v7NightShiftSpendingActual,
    spending: v7UnifiedSpendingOn ? v7Spending : null,
  });
  // Outermost wrapper: a linked prompt of a stopped/expired session is refused
  // before it starts and a real prompt outcome is reported to the controller.
  scheduler.worker = nightShiftExecutor.wrapWorker(scheduler.worker);
  // V7.1 P0-09: outermost scheduler worker wrapper. Every claimed prompt is
  // admission-checked, registered as an active stop-control task and its real
  // outcome reported. Cooperative abort/cancel only — never a process kill.
  scheduler.worker = v7StopControl.wrapPromptWorker(scheduler.worker);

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

  // V7.1 P0-05 — server-side local integration adapter. Resolves the SAME
  // lifecycle-allowed workspace the prompt route authorizes (project/repo/
  // worktree from DB rows only), builds a candidate commit from reviewed
  // artifact hashes in a disposable worktree, drives the pure integration
  // queue and updates the owner-supplied local target ref only after exact
  // combined checks. Local-only: no push, PR, force or remote transport.
  const v7LcResolveIntegrationWorkspace = (run) => {
    const context = createExecutionContext(db, {
      projectId: run.projectId,
      ...(run.execution?.repositoryId ? { repositoryId: run.execution.repositoryId } : {}),
      ...(run.execution?.worktreeId ? { worktreeId: run.execution.worktreeId } : {}),
      ...(run.execution?.branch ? { branch: run.execution.branch } : {}),
      mode: 'plan',
      permissionProfile: 'read-only',
    }, { ownerId: bootstrap.owner.id });
    const resolved = resolveExecutionDirectory(db, context);
    return {
      directory: resolved.directory, repositoryRoot: resolved.repositoryRoot, branch: resolved.branch,
      repositoryId: resolved.repositoryId, worktreeId: resolved.worktreeId,
    };
  };
  // W787 — durable Local CI evidence + owner-configured policy store and the
  // trusted gate provider injected into the lifecycle integration path. The
  // store uses additive lazy tables only (no migration). Governed by
  // default; no implicit policy => the gate fails closed.
  const v7LocalCIGateMode = resolveLocalCIMergeGateMode(v7LocalCIMergeGateMode);
  const v7LocalCIEvidenceStore = createLocalCIEvidenceStore({ db, now: v7NowFn, mode: v7LocalCIGateMode });
  const v7LocalCIGateProvider = createLocalCIGateProvider({ store: v7LocalCIEvidenceStore, mode: v7LocalCIGateMode });
  const v7MergeTrainSetup = createMergeTrainProviderSetup({
    explicitProvider: v7MergeTrainProvider, ciConfig: v7MergeTrainCiConfig, ciConfigPath: v7MergeTrainCiConfigPath,
    env: process.env, evidenceStore: v7LocalCIEvidenceStore, lifecycle: v7Lifecycle, now: v7NowFn,
    getIntegrationDoc: () => v7Integration._loadDoc(),
  });
  const v7MergeTrainProviderEffective = v7MergeTrainSetup.provider;
  const v7MergeTrainCiConfigResolved = v7MergeTrainSetup.config;
  const v7MergeTrainCiConfigError = v7MergeTrainSetup.error;
  v7Integration = createV7LifecycleIntegration({
    db,
    ownerUserId: bootstrap.owner.id,
    lifecycle: v7Lifecycle,
    now: v7NowFn,
    localCIMergeGateMode: v7LocalCIGateMode,
    localCIGateProvider: v7LocalCIGateProvider,
    localCIEvidenceStore: v7LocalCIEvidenceStore,
    leaseMs: Number.isFinite(v7IntegrationLeaseMs) && v7IntegrationLeaseMs > 0 ? Math.floor(v7IntegrationLeaseMs) : 600000,
    resolveWorkspace: v7LcResolveIntegrationWorkspace,
    requireApproval: v7RequireIntegrationApproval === true,
    ...(typeof v7IntegrationRunCommand === 'function' ? { runCommand: v7IntegrationRunCommand } : {}),
    // W805/W808 — trusted merge-train provider (server option or the real
    // default provider built from the trusted CI suite config; never request data).
    mergeTrainProvider: v7MergeTrainProviderEffective,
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
  // When the unified authority is ON it is the ONLY prompt spend gate (the
  // legacy v7 budget ledger gate is not called, so an attempt is never held
  // twice). The legacy gate remains unchanged when the unified flag is OFF.
  const v7BudgetEnforcementOn = v7BudgetEnforcement === true && v7UnifiedSpendingOn !== true;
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

  // ---- V7.1 P0-04 unified spending hold helpers -------------------------
  const v7HoldPromptForSpending = (run, decision) => {
    const meta = promptMeta(run);
    meta.v7SpendingHold = {
      at: queueNowIso(),
      code: typeof decision?.code === 'string' ? decision.code : 'spending_blocked',
      message: String(decision?.reason ?? 'the unified spending authority blocks dispatch').slice(0, 500),
      source: decision?.source ?? null,
      metric: decision?.metric ?? null,
    };
    db.prepare('UPDATE prompt_runs SET metadata_json = ?, updated_at = ? WHERE id = ?').run(promptMetaJson(meta), queueNowIso(), run.id);
    pushStep(run.id, 'Spending hold', `${meta.v7SpendingHold.code}: ${meta.v7SpendingHold.message}`.slice(0, 1000));
  };

  const v7ClearPromptSpendingHold = (run) => {
    const meta = promptMeta(run);
    if (!meta.v7SpendingHold) return false;
    delete meta.v7SpendingHold;
    db.prepare('UPDATE prompt_runs SET metadata_json = ?, updated_at = ? WHERE id = ?').run(promptMetaJson(meta), queueNowIso(), run.id);
    return true;
  };

  const v7PromoteSpendingHeldPrompts = () => {
    if (!v7UnifiedSpendingOn || !v7Spending) return 0;
    let rows;
    try { rows = db.prepare("SELECT * FROM prompt_runs WHERE status = 'waiting' ORDER BY rowid ASC").all(); } catch { return 0; }
    let released = 0;
    for (const row of rows) {
      const meta = promptMeta(row);
      if (!meta.v7SpendingHold) continue;
      const nextMeta = { ...meta };
      delete nextMeta.v7SpendingHold;
      const trial = { ...row, status: 'queued', metadata_json: promptMetaJson(nextMeta) };
      let blockers;
      try { blockers = promptDispatchBlockers(trial); } catch { continue; }
      if (blockers.length) continue;
      let gate;
      try { gate = v7Spending.preflightPromptDispatch(trial); } catch { continue; }
      if (!gate?.allowed) continue;
      if (v7LegacyBudgetGuard()) continue; // unmigrated legacy caps still block the claim
      const changed = db.prepare(`UPDATE prompt_runs SET status = 'queued', metadata_json = ?, version = COALESCE(version, 1) + 1, updated_at = ?
          WHERE id = ? AND status = 'waiting' AND lease_owner IS NULL`)
        .run(promptMetaJson(nextMeta), queueNowIso(), row.id);
      if (Number(changed.changes ?? 0) === 1) {
        released += 1;
        pushStep(row.id, 'Spending released', `the unified spending gate allows dispatch again (${gate.reason ?? gate.code ?? 'allowed'})`.slice(0, 1000));
      }
    }
    return released;
  };

  const v7SpendingMutated = () => {
    if (!v7UnifiedSpendingOn || !v7Spending) return;
    try { if (v7PromoteSpendingHeldPrompts() > 0) scheduler.kick(); } catch { /* promotion retries on the next tick */ }
  };

  if (v7HardwareEnforcementOn || v7BudgetEnforcementOn || v7WatchdogAdmissionOn || v7UnifiedSpendingOn) {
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
      if (v7UnifiedSpendingOn) {
        try { v7PromoteSpendingHeldPrompts(); } catch { /* promotion retries on the next tick */ }
        try { v7Spending?.sweepPromptReservations?.(); } catch { /* sweep retries on the next tick */ }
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
    if (v7UnifiedSpendingOn) {
      try { v7Spending?.sweepPromptReservations?.(); } catch { /* retried on the next tick */ }
      try { v7PromoteSpendingHeldPrompts(); } catch { /* retried on the next tick */ }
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

  // ---- V7.1 P0-07 Execution Readiness (owner-only) ------------------------
  // The pure evaluator (packages/shall-product/src/executionReadiness.js) makes
  // every status/remedy/overall decision. This adapter reads the REAL running
  // state: the effective createApp/env option values captured at boot, the live
  // hardware report, the gate-verified owner session, scheduler/compute/spending
  // leases+reservations, permission grants, the real EmergencyControlService
  // stop state, and the backups / recovery_tests rows. Missing or failing
  // sources stay absent (Unknown/Blocked) — never Enabled.
  //
  // No extra owner check is added here: the central auth gate already returns
  // 401 for a signed-out caller and 403 authz/route-not-wired for a signed-in
  // non-owner (legacy auth-unconfigured mode keeps bootstrap-owner behaviour).
  const v7ReadinessFlagSource = (envId, optionName) => {
    if (v7ReadinessSuppliedOptions.has(optionName)) {
      return { source: 'createApp', detail: `createApp option ${optionName}` };
    }
    const envRaw = v7ReadinessEnvAtCreate[envId];
    if (envRaw !== null) return { source: 'env', detail: `environment ${envId}=${JSON.stringify(envRaw)}` };
    return { source: 'runtime', detail: `${optionName} effective default false (env ${envId} not set)` };
  };

  const v7ReadinessFlags = () => {
    const flags = [];
    const push = (flag) => flags.push(flag);

    // 1. hardware claim-time enforcement (v7Runtime constructor received this
    //    exact boolean: v7Runtime.enforcementStatus().enabled.hardware).
    {
      const src = v7ReadinessFlagSource('SHALL_V7_HARDWARE_ENFORCEMENT', 'v7HardwareEnforcement');
      push({ id: 'SHALL_V7_HARDWARE_ENFORCEMENT', value: v7HardwareEnforcement === true, source: src.source, detail: src.detail,
        envVar: 'SHALL_V7_HARDWARE_ENFORCEMENT', option: 'v7HardwareEnforcement', flagValue: v7HardwareEnforcement === true });
    }

    // 2. global budget enforcement = legacy v7 budget gate OR the unified
    //    SpendingAuthority gate. app.js disables the legacy wrapper when the
    //    unified gate is ON, so the effective protection is the OR of the two.
    {
      const unifiedOn = v7UnifiedSpendingOn === true;
      const legacyOn = v7BudgetEnforcementOn === true;
      const src = unifiedOn
        ? v7ReadinessFlagSource('SHALL_V7_UNIFIED_SPENDING', 'v7UnifiedSpending')
        : v7ReadinessFlagSource('SHALL_V7_BUDGET_ENFORCEMENT', 'v7BudgetEnforcement');
      // F2 (SW-401): the gate flag alone is not a budget; a real configured
      // limit count from the ACTIVE authority is part of the effective value
      // and is re-read on every readiness evaluation.
      const limits = readV7BudgetLimitState({ unifiedOn, spending: v7Spending, runtime: v7Runtime });
      push(v7BudgetReadinessFlag({ unifiedOn, legacyOn, src, legacyFlagValue: v7BudgetEnforcement === true, limits }));
    }

    // 3. watchdog admission block
    {
      const src = v7ReadinessFlagSource('SHALL_V7_WATCHDOG_ADMISSION_BLOCK', 'v7WatchdogAdmissionBlock');
      push({ id: 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK', value: v7WatchdogAdmissionBlock === true, source: src.source, detail: src.detail,
        envVar: 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK', option: 'v7WatchdogAdmissionBlock', flagValue: v7WatchdogAdmissionBlock === true });
    }

    // 4. Night Shift executor (background auto-run option)
    {
      const src = v7ReadinessFlagSource('SHALL_NIGHT_SHIFT_EXECUTOR', 'autoRunNightShift');
      push({ id: 'SHALL_NIGHT_SHIFT_EXECUTOR', value: autoRunNightShift === true, source: src.source, detail: src.detail,
        envVar: 'SHALL_NIGHT_SHIFT_EXECUTOR', option: 'autoRunNightShift', flagValue: autoRunNightShift === true });
    }

    // 5. managed idle-model unload: the flag alone is not enough — it is only
    //    armed when v7Runtime has a callable unloadModel. hardwareUnloadStatus()
    //    is the runtime's own armed/disabledReason view.
    {
      const src = v7ReadinessFlagSource('SHALL_V7_HARDWARE_UNLOAD', 'v7HardwareUnload');
      let unload = null;
      try { unload = v7Runtime.hardwareUnloadStatus(); } catch { unload = null; }
      const enabled = unload?.enabled === true;
      const armed = unload?.armed === true;
      const detail = enabled
        ? (armed ? `${src.detail}; idle-model unload armed (unloadModel wired)` : `${src.detail}; requested but NOT armed: ${unload?.disabledReason ?? 'unload runtime unavailable'}`)
        : `${src.detail}; idle-model unload not requested`;
      push({ id: 'SHALL_V7_HARDWARE_UNLOAD', value: armed, source: src.source, detail,
        envVar: 'SHALL_V7_HARDWARE_UNLOAD', option: 'v7HardwareUnload', flagValue: v7HardwareUnload === true,
        note: enabled && !armed ? 'flag on but no armed unload runtime — effective value false' : null });
    }

    // 6. egress enforcement: effective state comes from v7Egress.status().enabled
    //    (explicit flag OR owner-persisted egress state; corrupt state fails ON).
    {
      const src = v7ReadinessFlagSource('SHALL_V7_EGRESS_ENFORCEMENT', 'v7EgressEnforcement');
      let egress = null;
      try { egress = v7Egress.status(); } catch { egress = null; }
      const active = egress?.enabled === true;
      const flagOn = v7EgressEnforcement === true;
      const source = active && !flagOn ? 'runtime' : src.source;
      const detail = active
        ? (flagOn ? `${src.detail}; egress enforcement active` : 'owner-persisted egress state active (runtime enforcement)')
        : `${src.detail}; no owner egress state`;
      push({ id: 'SHALL_V7_EGRESS_ENFORCEMENT', value: active, source, detail,
        envVar: 'SHALL_V7_EGRESS_ENFORCEMENT', option: 'v7EgressEnforcement', flagValue: flagOn,
        note: active && !flagOn ? 'effective egress enforcement comes from owner-persisted state, not the flag' : null });
    }
    return flags;
  };

  const v7ReadinessCollect = ({ nowMs, nowIso, target, request }) => {
    const collectionErrors = [];
    const sources = [];
    const fail = (source, error) => {
      if (collectionErrors.length >= 12) return;
      collectionErrors.push({ source, code: typeof error?.code === 'string' ? error.code : null });
    };
    const { effectiveConfig, provenance } = buildReadinessEffectiveConfig({
      observedAt: nowIso, capturedAt: v7ReadinessCapturedAt, flags: v7ReadinessFlags(),
    });
    sources.push({ id: 'effectiveConfig', basis: 'createApp options + env defaults captured at runtime boot', observedAt: nowIso, capturedAt: v7ReadinessCapturedAt });
    const observations = {};

    // --- host: the same live hardware report GET /api/v1/v7/hardware returns ---
    try {
      const report = v7Runtime.evaluateHardware();
      const snapshot = v7HostFactsCache ? v7LastHostFactsSnapshot : null;
      const hostResult = v7HostReadinessObservation({ report, snapshot, fallbackObservedAt: nowIso });
      if (hostResult.host) {
        observations.host = hostResult.host;
        sources.push(hostResult.source);
      } else fail('host', hostResult.error);
    } catch (error) { fail('host', error); }

    // --- identity: the gate-verified owner session (or honest unconfigured state) ---
    try {
      const authContext = request?.authContext ?? null;
      const authSession = request?.authSession ?? null;
      const signedIn = Boolean(authContext);
      let expiresAt = null;
      if (authSession) {
        const times = [authSession.idleExpiresAt, authSession.absoluteExpiresAt].map((v) => Date.parse(v)).filter(Number.isFinite);
        if (times.length) expiresAt = new Date(Math.min(...times)).toISOString();
      }
      const identity = identityObservationFromAuthStatus(
        { configured: authConfigured === true, signedIn: authConfigured === true && signedIn, locked: false },
        {
          observedAt: nowIso,
          ownerBound: authContext ? authIsInstanceOwner(authContext) === true : null,
          sessionValid: authContext ? true : null,
          expiresAt,
        },
      );
      if (identity) {
        observations.identity = { ...identity, evidence: 'auth status + owner session from the request gate' };
        sources.push({ id: 'identity', basis: authConfigured === true ? 'auth/status semantics + gate-verified owner session' : 'auth/status semantics (auth not configured)', observedAt: nowIso });
      } else fail('identity', null);
    } catch (error) { fail('identity', error); }

    // --- leases/reservations: compute leases, running prompt leases and the
    //     ACTIVE budget authority's outstanding reservations. While unified
    //     spending is ON the legacy v7 budget ledger is not an authority, so
    //     its (possibly stale) outstanding rows are NOT observed; the unified
    //     SpendingAuthority reservations are the budget observation instead. ---
    try {
      const active = [];
      let complete = true;
      try {
        const leases = computeNetwork.listLeases({ status: 'active' }) ?? [];
        for (const lease of leases) {
          active.push({ id: `compute:${lease.id}`, kind: 'compute', owner: lease.workerId ?? null, expiresAt: v7ReadinessIso(lease.leaseExpiresAt) });
        }
      } catch (error) { complete = false; fail('leases.compute', error); }
      try {
        const rows = db.prepare("SELECT id, lease_owner, lease_expires_at FROM prompt_runs WHERE status = 'running' AND lease_owner IS NOT NULL ORDER BY COALESCE(started_at, created_at) ASC LIMIT 500").all();
        for (const row of rows) {
          active.push({ id: `prompt:${row.id}`, kind: 'prompt', owner: row.lease_owner ?? null, expiresAt: v7ReadinessIso(row.lease_expires_at) });
        }
      } catch (error) { complete = false; fail('leases.prompts', error); }
      if (v7UnifiedSpendingOn === true && v7Spending) {
        try {
          const spending = v7Spending.status();
          for (const call of Array.isArray(spending?.outstandingCalls) ? spending.outstandingCalls : []) {
            active.push({ id: `spending:${call.reservationId}`, kind: 'spending_reservation', owner: call.operationId ?? null, expiresAt: v7ReadinessIso(call.expiresAt) });
          }
        } catch (error) { complete = false; fail('leases.spending', error); }
      } else {
        try {
          const outstanding = v7Runtime.budget.outstanding();
          for (const reservation of Array.isArray(outstanding?.outstanding) ? outstanding.outstanding : []) {
            active.push({ id: `budget:${reservation.id}`, kind: 'budget_reservation', owner: reservation.note ?? reservation.category ?? null, expiresAt: v7ReadinessIso(reservation.expiresAt) });
          }
        } catch (error) { complete = false; fail('leases.budget', error); }
      }
      let waiting = 0;
      try {
        waiting = Number(db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status IN ('queued','waiting') AND cancel_requested = 0 AND lease_owner IS NULL").get()?.c ?? 0);
      } catch (error) { complete = false; fail('leases.queue', error); }
      let schedulerConcurrency = null;
      try {
        const raw = Number(scheduler?.concurrency);
        if (Number.isFinite(raw) && raw > 0) schedulerConcurrency = Math.trunc(raw);
      } catch { schedulerConcurrency = null; }
      if (complete) {
        const activePrompts = active.filter((lease) => lease.kind === 'prompt').length;
        const contention = schedulerConcurrency !== null && activePrompts >= schedulerConcurrency && waiting > 0;
        observations.leases = { observedAt: nowIso, observable: true, active, contention };
        sources.push({ id: 'leases', basis: v7UnifiedSpendingOn === true
          ? 'computeNetwork.listLeases(active) + running prompt_runs leases + outstanding unified SpendingAuthority reservations'
          : 'computeNetwork.listLeases(active) + running prompt_runs leases + outstanding v7 budget reservations', observedAt: nowIso, schedulerConcurrency, waiting });
      } else {
        observations.leases = { observedAt: nowIso, observable: false, active: [] };
      }
    } catch (error) { fail('leases', error); }

    // --- permissions: the effective mode for the next execution. No query =>
    //     the runtime's support-server default for new prompts (auto); an
    //     explicit promptId/projectId query scopes it to that real target. ---
    try {
      const ownerId = request?.ownerId ?? bootstrap.owner.id;
      let mode = 'auto';
      let projectId = null;
      let basis = 'runtime default for new prompts (auto, policy-bounded); per-prompt overrides stay in effect';
      let grants = [];
      if (target?.promptId) {
        const run = db.prepare('SELECT id, project_id, permission_mode FROM prompt_runs WHERE id = ?').get(String(target.promptId)) ?? null;
        if (run) {
          mode = typeof run.permission_mode === 'string' ? run.permission_mode : 'auto';
          projectId = run.project_id ?? null;
          basis = `prompt run ${run.id} permission_mode`;
        } else {
          basis = `prompt ${String(target.promptId)} not found; runtime default for new prompts (auto)`;
        }
      } else if (target?.projectId) {
        projectId = String(target.projectId);
        basis = 'runtime default for new prompts (auto), scoped to the requested project';
      }
      if (projectId) {
        try {
          grants = (permissions.listGrants({ projectId, userId: ownerId }) ?? []).map((grant) => ({
            id: grant.id ?? null,
            mode: grant.mode ?? null,
            status: grant.status ?? null,
            active: grant.active === true,
            revokedAt: grant.revokedAt ?? null,
            expiresAt: grant.expiresAt ?? null,
          }));
        } catch { grants = []; }
      }
      observations.permissions = {
        observedAt: nowIso, mode, effectiveMode: mode, permissionMode: mode,
        activeGrants: Array.isArray(grants) ? grants : [], projectId, userId: ownerId,
      };
      sources.push({ id: 'permissions', basis, observedAt: nowIso });
    } catch (error) { fail('permissions', error); }

    // --- stop path: the real EmergencyControlService (active stops freeze
    //     dispatch; pending acknowledgements are not a confirmed stop). In the
    //     legacy auth-unconfigured single-owner mode a short-lived DB-derived
    //     context is minted exactly like the emergency routes do, then revoked. ---
    let legacyEmergencySessionId = null;
    try {
      let context = request?.authContext ?? null;
      if (!context && !authRouteGateEnabled) {
        const minted = accountMigration.createSessionForUser({ userId: bootstrap.owner.id, idleTtlMs: 300_000, absoluteTtlMs: 300_000 });
        legacyEmergencySessionId = minted.sessionId;
        context = principalAuthz.resolveSession(minted.token);
      }
      if (!context) {
        fail('stopPath', null);
      } else {
        const stops = emergencyControl.listStops({ context, limit: 500 }) ?? [];
        let pending = 0;
        for (const stop of stops) if (Array.isArray(stop?.pending)) pending += stop.pending.length;
        observations.stopPath = {
          observedAt: nowIso, available: true, control: 'emergencyControl.listStops',
          dispatchFrozen: stops.length > 0, engaged: stops.length > 0,
          pendingAcknowledgements: pending, unresolved: pending > 0,
        };
        sources.push({ id: 'stopPath', basis: 'EmergencyControlService.listStops (active stops + pending acknowledgements)', observedAt: nowIso, activeStops: stops.length });
      }
    } catch (error) { fail('stopPath', error); }
    finally {
      if (legacyEmergencySessionId) {
        try { accountMigration.revokeSession({ sessionId: legacyEmergencySessionId, reason: 'v7-readiness-legacy-context' }); } catch { /* best-effort cleanup */ }
      }
    }

    // --- backup freshness + last verified restore (DB evidence only) ---
    try {
      observations.backup = v7ReadinessBackupObservation(db, nowIso);
      sources.push({ id: 'backup', basis: 'backups (latest completed) + recovery_tests (newest completed, result.ok===true)', observedAt: nowIso });
    } catch (error) { fail('backup', error); }

    return { effectiveConfig, observations, provenance, sources, collectionErrors };
  };

  // F3 (SW-401): this runtime can egress, so egress enforcement is REQUIRED for
  // unattended readiness (the pure default treats it as optional for callers
  // that cannot egress). Supervised readiness is unaffected.
  // SW-409/F4: durable, bounded, content-free check/recheck history lives in
  // one workforce_settings row (no migration); a corrupt row fails closed
  // (503) before a snapshot is returned and is never reset.
  const v7ReadinessHistoryStore = createV7ReadinessHistory({ db });
  const v7Readiness = createV7ReadinessHistoryRuntime({
    runtime: createExecutionReadinessRuntime({ now: v7NowFn, collect: v7ReadinessCollect, policy: createV7ReadinessPolicy() }),
    history: v7ReadinessHistoryStore,
  });
  const v7ReadinessErrorResponse = (c, error) => c.json({
    error: typeof error?.message === 'string' ? error.message : 'execution readiness is unavailable',
    code: typeof error?.code === 'string' ? error.code : 'v7/readiness-unavailable',
  }, 503);
  const v7ReadinessRequestContext = (c) => ({
    authContext: c.get('authContext') ?? null,
    authSession: c.get('authSession') ?? null,
    ownerId: c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id,
  });
  const v7ReadinessTarget = (c) => ({
    promptId: c.req.query('promptId') ?? null,
    projectId: c.req.query('projectId') ?? null,
  });

  app.get('/api/v1/v7/readiness', (c) => {
    try {
      const readiness = v7Readiness.check({ recheck: false, target: v7ReadinessTarget(c), request: v7ReadinessRequestContext(c) });
      return c.json({ readiness });
    } catch (error) { return v7ReadinessErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/readiness/recheck', (c) => {
    try {
      const readiness = v7Readiness.check({ recheck: true, target: v7ReadinessTarget(c), request: v7ReadinessRequestContext(c) });
      return c.json({ readiness });
    } catch (error) { return v7ReadinessErrorResponse(c, error); }
  });
  app.get('/api/v1/v7/readiness/history', (c) => {
    try {
      const history = v7ReadinessHistoryStore.view();
      if (history.corrupt) return c.json({ error: 'the persisted readiness history failed integrity validation; refusing to serve or modify it', code: 'v7/readiness-history-corrupt', history }, 503);
      return c.json({ history });
    } catch (error) { return v7ReadinessErrorResponse(c, error); }
  });

  // ---- V7.1 P0-12 durable qualification runtime (owner-only) ---------------
  // The pure qualificationRunner core owns every time/status/checkpoint rule;
  // this runtime only persists its sealed snapshots (ONE workforce_settings
  // row v7.qualification.state.v1, no migration), supplies the real wall clock
  // and the LIVE effective protection flags, and exposes owner-only routes.
  // The central v7 auth gate already returns 401 signed-out and 403
  // authz/route-not-wired for a signed-in non-owner (legacy auth-unconfigured
  // mode keeps bootstrap-owner behaviour exactly like the other v7 routes).
  // No route accepts an `at` timestamp: transition times come from v7NowFn.
  const v7QualificationEffectiveFlags = () => {
    try {
      const flags = {};
      for (const flag of v7ReadinessFlags()) {
        if (typeof flag?.id === 'string' && typeof flag?.value === 'boolean') flags[flag.id] = flag.value;
      }
      return Object.keys(flags).length > 0 ? flags : null;
    } catch { return null; }
  };
  const v7Qualification = createV7QualificationRuntime({
    db,
    now: v7NowFn,
    tickEnabled: v7QualificationTick === true,
    policy: v7QualificationPolicy,
  });
  const v7QualificationErrorResponse = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'v7/qualification-error';
    const status = Number.isInteger(error?.status) ? error.status : 500;
    const payload = { error: typeof error?.message === 'string' ? error.message : 'qualification runtime error', code };
    if (error?.details !== null && error?.details !== undefined) payload.details = error.details;
    if (Array.isArray(error?.details?.blockers)) payload.blockers = error.details.blockers;
    return c.json(payload, status);
  };
  const v7QualificationReadinessSnapshot = (c) => v7Readiness.check({ recheck: false, target: v7ReadinessTarget(c), request: v7ReadinessRequestContext(c) });
  const v7QualificationReadinessSnapshotOrNull = (c) => { try { return v7QualificationReadinessSnapshot(c); } catch { return null; } };
  const v7QualificationBackgroundReadiness = createQualificationBackgroundReadinessProbe({ readiness: v7Readiness, accountMigration, principalAuthz, ownerId: bootstrap.owner.id, authRouteGateEnabled });
  const v7QualificationReadinessUnavailable = () => new QualificationRuntimeError(
    'qualification_runtime/readiness_unavailable',
    'execution readiness is unavailable; no qualification state was changed',
    503,
  );
  registerV7QualificationEvidenceRoute(app, { db, now: v7NowFn, isOwner: authIsInstanceOwner });

  app.get('/api/v1/v7/qualification/status', (c) => {
    try {
      const status = v7Qualification.status();
      return c.json({
        status: {
          ...status,
          effectiveFlags: v7QualificationEffectiveFlags(),
          buildIdHint: typeof v7QualificationBuildId === 'string' && v7QualificationBuildId.trim() ? v7QualificationBuildId.trim() : null,
        },
      });
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });
  app.get('/api/v1/v7/qualification/windows', (c) => {
    try { return c.json(v7Qualification.windows()); } catch (error) { return v7QualificationErrorResponse(c, error); }
  });
  app.get('/api/v1/v7/qualification/plans', (c) => {
    try { return c.json(v7Qualification.listPlans()); } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.get('/api/v1/v7/qualification/plans/:runId', (c) => {
    try { return c.json(v7Qualification.getPlan(c.req.param('runId'))); } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.get('/api/v1/v7/qualification/summary', (c) => {
    try {
      const runId = c.req.query('runId');
      return c.json(v7Qualification.summary({ runId: typeof runId === 'string' && runId.trim() ? runId.trim() : undefined }));
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/plans', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      let readinessSnapshot;
      try { readinessSnapshot = v7QualificationReadinessSnapshot(c); } catch { throw v7QualificationReadinessUnavailable(); }
      const view = v7Qualification.createPlan({
        runId: body.runId,
        windowId: body.windowId ?? body.window,
        buildId: body.buildId,
        flags: body.flags,
        scope: body.scope,
        ownerId: ownerIdForRequest(c),
        readinessSnapshot,
      });
      return c.json(view, 201);
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/start', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      let readinessSnapshot;
      try { readinessSnapshot = v7QualificationReadinessSnapshot(c); } catch { throw v7QualificationReadinessUnavailable(); }
      const view = v7Qualification.start({
        runId: body.runId,
        explicit: body.explicit === true,
        note: body.note,
        actor: ownerIdForRequest(c),
        readinessSnapshot,
        effectiveFlags: v7QualificationEffectiveFlags(),
      });
      return c.json(view);
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/tick', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      const effectiveFlags = v7QualificationEffectiveFlags();
      if (!effectiveFlags) {
        throw new QualificationRuntimeError(
          'qualification_runtime/flags_unavailable',
          'the current effective protection flags are unavailable; the qualification tick was refused fail-closed',
          503,
        );
      }
      const statedBuildId = typeof body.buildId === 'string' && body.buildId.trim()
        ? body.buildId.trim()
        : (typeof v7QualificationBuildId === 'string' && v7QualificationBuildId.trim() ? v7QualificationBuildId.trim() : undefined);
      const view = v7Qualification.tick({
        runId: body.runId,
        note: body.note,
        effectiveFlags,
        buildId: statedBuildId, readiness: v7QualificationReadinessSnapshotOrNull(c),
      });
      return c.json(view);
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/pause', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      return c.json(v7Qualification.pause({
        runId: body.runId, reason: body.reason, note: body.note, actor: ownerIdForRequest(c), readiness: v7QualificationReadinessSnapshotOrNull(c),
      }));
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/resume', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      return c.json(v7Qualification.resume({
        runId: body.runId, note: body.note, actor: ownerIdForRequest(c), readiness: v7QualificationReadinessSnapshotOrNull(c),
      }));
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/observe', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      return c.json(v7Qualification.observe({
        runId: body.runId, checkpointId: body.checkpointId, note: body.note,
        evidence: body.evidence, actor: ownerIdForRequest(c), readiness: v7QualificationReadinessSnapshotOrNull(c),
      }));
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/outcomes', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      return c.json(v7Qualification.recordOutcome({
        runId: body.runId, caseId: body.caseId, outcome: body.outcome,
        evidence: body.evidence, note: body.note, readiness: v7QualificationReadinessSnapshotOrNull(c),
      }));
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/incidents', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      return c.json(v7Qualification.recordIncident({
        runId: body.runId, type: body.type, severity: body.severity,
        detail: body.detail, caseId: body.caseId, id: body.id, readiness: v7QualificationReadinessSnapshotOrNull(c),
      }));
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/incidents/resolve', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      return c.json(v7Qualification.resolveIncident({
        runId: body.runId, id: body.id, resolution: body.resolution, readiness: v7QualificationReadinessSnapshotOrNull(c),
      }));
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/defects', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      return c.json(v7Qualification.recordDefect({
        runId: body.runId, title: body.title, severity: body.severity,
        caseId: body.caseId, detail: body.detail, id: body.id, readiness: v7QualificationReadinessSnapshotOrNull(c),
      }));
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/defects/resolve', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      return c.json(v7Qualification.resolveDefect({
        runId: body.runId, id: body.id, resolution: body.resolution, readiness: v7QualificationReadinessSnapshotOrNull(c),
      }));
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.post('/api/v1/v7/qualification/daily-log', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = parsed.body;
    try {
      return c.json(v7Qualification.dailyLog({
        runId: body.runId, note: body.note, actor: ownerIdForRequest(c), readiness: v7QualificationReadinessSnapshotOrNull(c),
      }));
    } catch (error) { return v7QualificationErrorResponse(c, error); }
  });

  app.get('/api/v1/v7/status', (c) => {
    try {
      const status = v7Runtime.status();
      // While unified spending is ON the legacy ledger counters are not the
      // effective budget state; report the ONE SpendingAuthority instead.
      if (v7UnifiedSpendingOn === true && v7Spending && status && status.ok !== false) {
        let spending;
        try { spending = v7Spending.status(); } catch (error) { return v7SpendingErrorResponse(c, error); }
        status.budget = {
          authority: 'unified',
          revision: spending.revision,
          currency: spending.currency,
          timezone: spending.timezone,
          limitCount: Array.isArray(spending.budgets) ? spending.budgets.length : 0,
          outstandingCount: Array.isArray(spending.outstandingCalls) ? spending.outstandingCalls.length : 0,
          outstandingMinor: Number.isFinite(spending.outstanding?.amountMinor) ? spending.outstanding.amountMinor : null,
          complete: spending.complete === true,
        };
      }
      return c.json(status);
    } catch (error) { return v7ErrorResponse(c, error); }
  });

  // Owner-only enforcement diagnostics: the opt-in flags, the latest hardware
  // claim-admission gate (cap + reasons), per-prompt reservation records,
  // budget-held prompt ids and advisory watchdog escalations. Read-only.
  app.get('/api/v1/v7/enforcement', (c) => {
    try { return c.json({ enforcement: v7Runtime.enforcementStatus() }); } catch (error) { return v7ErrorResponse(c, error); }
  });

  // ---- C1 budget ledger routes (single-authority compatibility) ------------
  // While SHALL_V7_UNIFIED_SPENDING=1 these legacy routes READ/WRITE the ONE
  // unified SpendingAuthority and never store a second cap in
  // v7.runtime.state.v1 (the unified prompt gate never consults that ledger).
  // Config/read routes are projected into the legacy shape; legacy hold-model
  // mutations are refused with 409 v7/budget-authority-unified and an
  // actionable pointer. With the flag OFF the block is the pre-existing
  // legacy behaviour unchanged.
  const v7LegacyUnifiedBudget = () => (v7UnifiedSpendingOn === true && v7Spending ? v7Spending : null);
  const v7LegacyBudgetUnmigratedView = () => {
    const legacy = v7LegacyBudgetRead();
    if (!legacy.ok) return { count: 0, limits: [], unreadable: true, error: legacy.error };
    if (legacy.limits.length === 0) return null;
    return { count: legacy.limits.length, limits: legacy.limits, code: 'legacy_budget_limit_unmigrated' };
  };
  app.get('/api/v1/v7/budget', (c) => {
    const unified = v7LegacyUnifiedBudget();
    if (unified) {
      try {
        const budget = unified.legacyBudget.state();
        const legacy = v7LegacyBudgetUnmigratedView();
        if (legacy) budget.unmigratedLegacyLimits = legacy;
        return c.json({ budget, authority: 'unified' });
      } catch (error) { return v7SpendingErrorResponse(c, error); }
    }
    try { return c.json({ budget: v7Runtime.budget.state() }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.get('/api/v1/v7/budget/limits', (c) => {
    const unified = v7LegacyUnifiedBudget();
    if (unified) {
      try {
        const body = unified.legacyBudget.limits();
        const legacy = v7LegacyBudgetUnmigratedView();
        if (legacy) body.unmigratedLegacyLimits = legacy.limits;
        if (legacy?.unreadable) body.legacyBudgetStateError = legacy.error;
        return c.json(body);
      } catch (error) { return v7SpendingErrorResponse(c, error); }
    }
    try { return c.json(v7Runtime.budget.limits()); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/limits', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const unified = v7LegacyUnifiedBudget();
    if (unified) {
      try {
        const body = parsed.body;
        // Preserve the legacy scope validation (tenant + existence) before the
        // flat scope is translated to its authoritative hierarchy path.
        if (typeof body.scope === 'string' && typeof body.scopeId === 'string'
            && Object.prototype.hasOwnProperty.call(V7_LEGACY_BUDGET_SCOPE_KEYS, body.scope)) {
          v7Runtime.validateBudgetScope({ [V7_LEGACY_BUDGET_SCOPE_KEYS[body.scope]]: body.scopeId });
        }
        const limit = unified.legacyBudget.setLimit(body);
        v7SpendingMutated();
        return c.json({ limit, authority: 'unified' }, 201);
      } catch (error) {
        if (error instanceof V7RuntimeError || error?.name === 'V7RuntimeError') return v7ErrorResponse(c, error);
        return v7SpendingErrorResponse(c, error);
      }
    }
    try { return c.json({ limit: v7Runtime.budget.setLimit(parsed.body) }, 201); } catch (error) { return v7ErrorResponse(c, error); }
  });
  const v7RemoveBudgetLimit = (c) => {
    const unified = v7LegacyUnifiedBudget();
    if (unified) {
      try {
        const id = c.req.param('id');
        const hasUnified = unified.listBudgets().some((budget) => budget.id === id);
        const legacy = v7LegacyBudgetRead();
        if (!legacy.ok) return c.json({ error: legacy.error ?? 'v7 runtime state unreadable', code: 'v7/state-unreadable' }, 503);
        const legacyLimit = legacy.limits.find((limit) => limit.id === id);
        if (legacyLimit && !hasUnified) {
          // Removal-only: clears a PRE-EXISTING legacy ledger limit so the
          // fail-closed unmigrated-limit guard can release. It never creates a cap.
          const removed = v7Runtime.budget.removeLimit(id);
          if (!removed) return c.json({ error: 'budget limit not found', code: 'v7/not-found' }, 404);
          v7SpendingMutated();
          return c.json({ removed: true, id, authority: 'legacy', note: 'removed a pre-existing legacy v7 budget limit; unified budgets are unaffected' });
        }
        if (hasUnified) {
          return c.json({
            error: `budget "${id}" is a unified SpendingAuthority budget and cannot be deleted through the legacy route (the pure authority has no removeBudget operation). Update its caps with POST /api/v1/v7/spending/budgets or POST /api/v1/v7/budget/limits; nothing was changed.`,
            code: 'v7/budget-legacy-remove-unsupported',
            authority: 'unified',
            id,
            use: 'POST /api/v1/v7/spending/budgets',
          }, 409);
        }
        return c.json({ error: 'budget limit not found', code: 'v7/not-found' }, 404);
      } catch (error) { return v7SpendingErrorResponse(c, error); }
    }
    try {
      const removed = v7Runtime.budget.removeLimit(c.req.param('id'));
      if (!removed) return c.json({ error: 'budget limit not found', code: 'v7/not-found' }, 404);
      return c.json({ removed: true, id: c.req.param('id') });
    } catch (error) { return v7ErrorResponse(c, error); }
  };
  app.post('/api/v1/v7/budget/limits/:id/remove', v7RemoveBudgetLimit);
  app.delete('/api/v1/v7/budget/limits/:id', v7RemoveBudgetLimit);
  const v7BudgetOutstanding = (c) => {
    const unified = v7LegacyUnifiedBudget();
    if (unified) {
      try { return c.json(unified.legacyBudget.outstanding()); } catch (error) { return v7SpendingErrorResponse(c, error); }
    }
    try { return c.json(v7Runtime.budget.outstanding()); } catch (error) { return v7ErrorResponse(c, error); }
  };
  app.get('/api/v1/v7/budget/outstanding', v7BudgetOutstanding);
  app.get('/api/v1/v7/budget/reservations/outstanding', v7BudgetOutstanding);
  app.post('/api/v1/v7/budget/preflight', async (c) => {
    if (v7LegacyUnifiedBudget()) {
      return v7LegacyBudgetRefuse(c, 'POST /api/v1/v7/budget/preflight', 'GET /api/v1/v7/spending/status',
        'Unified admission is decided atomically at prompt claim time; no legacy preflight hold is recorded.');
    }
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json({ decision: v7Runtime.budget.preflight(parsed.body) }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/reservations', async (c) => {
    if (v7LegacyUnifiedBudget()) {
      return v7LegacyBudgetRefuse(c, 'POST /api/v1/v7/budget/reservations', null,
        'Unified reservations are created only by the prompt dispatch gate; there is no manual reserve route.');
    }
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const decision = v7Runtime.budget.reserve(parsed.body);
      return c.json(decision, decision.allowed ? 201 : 409);
    } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/reservations/:id/reconcile', async (c) => {
    if (v7LegacyUnifiedBudget()) {
      return v7LegacyBudgetRefuse(c, 'POST /api/v1/v7/budget/reservations/:id/reconcile', 'GET /api/v1/v7/spending/receipts',
        'Unified reservations are settled automatically from the prompt outcome; no manual legacy reconcile is accepted.');
    }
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
    if (v7LegacyUnifiedBudget()) {
      return v7LegacyBudgetRefuse(c, 'POST /api/v1/v7/budget/reservations/:id/release', 'GET /api/v1/v7/spending/receipts',
        'Unified reservations are released automatically when a prompt attempt does not complete; no manual legacy release is accepted.');
    }
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const options = parsed.body.reason !== undefined ? { reason: parsed.body.reason } : {};
      return c.json({ release: v7Runtime.budget.release(c.req.param('id'), options) });
    } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/quarantine', (c) => {
    if (v7LegacyUnifiedBudget()) {
      return v7LegacyBudgetRefuse(c, 'POST /api/v1/v7/budget/quarantine', 'POST /api/v1/v7/spending/quarantine');
    }
    try { return c.json({ quarantine: v7Runtime.budget.quarantineExpired() }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/unknown/:usageId/resolve', async (c) => {
    if (v7LegacyUnifiedBudget()) {
      return v7LegacyBudgetRefuse(c, 'POST /api/v1/v7/budget/unknown/:usageId/resolve', 'POST /api/v1/v7/spending/unknown/:usageId/resolve');
    }
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json({ resolution: v7Runtime.budget.resolveUnknown(c.req.param('usageId'), parsed.body) }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/unattended-profiles', async (c) => {
    if (v7LegacyUnifiedBudget()) {
      return v7LegacyBudgetRefuse(c, 'POST /api/v1/v7/budget/unattended-profiles', 'POST /api/v1/v7/spending/unattended-profiles');
    }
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
    if (v7LegacyUnifiedBudget()) {
      return v7LegacyBudgetRefuse(c, 'POST /api/v1/v7/budget/billing-permissions', 'POST /api/v1/v7/spending/billing-permissions',
        'The unified billing permission scope must be a full hierarchy path (accountId → …), not a flat legacy scope.');
    }
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const permission = v7Runtime.budget.grantBillingPermission(parsed.body, ownerIdForRequest(c));
      return c.json({ billingPermission: permission }, 201);
    } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/budget/billing-permissions/:id/revoke', (c) => {
    if (v7LegacyUnifiedBudget()) {
      return v7LegacyBudgetRefuse(c, 'POST /api/v1/v7/budget/billing-permissions/:id/revoke', 'POST /api/v1/v7/spending/billing-permissions/:id/revoke');
    }
    try { return c.json({ billingPermission: v7Runtime.budget.revokeBillingPermission(c.req.param('id')) }); } catch (error) { return v7ErrorResponse(c, error); }
  });

  // ---- V7.1 P0-04 unified spending authority (owner-only) -----------------
  // Central auth gate applies unchanged: signed-out -> 401 auth/not-signed-in,
  // signed-in non-owner -> 403 authz/route-not-wired, instance owner -> 200.
  // No body actor/owner/tenant/grantedBy is trusted. A tampered or unreadable
  // sha256 state row returns 503 and the prompt gate holds (fail closed).
  const v7SpendingErrorResponse = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'v7/error';
    if (error instanceof SpendingRuntimeError || error?.name === 'SpendingRuntimeError') {
      return c.json({ error: error.message, code }, Number.isInteger(error.status) ? error.status : 400);
    }
    if (error?.name === 'SpendingAuthorityError' || code.startsWith('spending/')) {
      const status = /unknown-usage|unknown-reservation|not-found/.test(code) ? 404
        : /already-reconciled|budget-path-mismatch|budget-id-mismatch|scope-hierarchy-mismatch|scope-id-conflict/.test(code) ? 409 : 400;
      return c.json({ error: error?.message ?? 'spending authority error', code }, status);
    }
    return v7ErrorResponse(c, error);
  };

  app.get('/api/v1/v7/spending/status', (c) => {
    try { return c.json({ spending: v7Spending.status() }); } catch (error) { return v7SpendingErrorResponse(c, error); }
  });
  app.get('/api/v1/v7/spending/budgets', (c) => {
    try {
      return c.json({
        budgets: v7Spending.listBudgets(),
        currency: v7Spending.status().currency,
        timezone: v7Spending.status().timezone,
      });
    } catch (error) { return v7SpendingErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/spending/budgets', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const budget = v7Spending.setBudget(parsed.body);
      v7SpendingMutated();
      return c.json({ budget }, 201);
    } catch (error) { return v7SpendingErrorResponse(c, error); }
  });
  app.get('/api/v1/v7/spending/reservations', (c) => {
    try { return c.json(v7Spending.listReservations()); } catch (error) { return v7SpendingErrorResponse(c, error); }
  });
  app.get('/api/v1/v7/spending/receipts', (c) => {
    try {
      const receipts = v7Spending.listReceipts({
        reservationId: c.req.query('reservationId'),
        operationId: c.req.query('operationId'),
      });
      return c.json({ receipts });
    } catch (error) { return v7SpendingErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/spending/unknown/:usageId/resolve', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const allowed = new Set(['kind', 'amountMinor', 'at', 'note', 'receipt']);
    for (const key of Object.keys(parsed.body)) {
      if (!allowed.has(key)) return c.json({ error: `unknown resolution field "${key}"`, code: 'v7/invalid-body' }, 400);
    }
    try {
      const resolution = v7Spending.resolveUnknown(c.req.param('usageId'), parsed.body);
      v7SpendingMutated();
      return c.json({ resolution });
    } catch (error) { return v7SpendingErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/spending/quarantine', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try {
      const quarantine = v7Spending.quarantineExpired(parsed.body);
      v7SpendingMutated();
      return c.json({ quarantine });
    } catch (error) { return v7SpendingErrorResponse(c, error); }
  });
  app.get('/api/v1/v7/spending/billing-permissions', (c) => {
    try { return c.json({ billingPermissions: v7Spending.listBillingPermissions() }); } catch (error) { return v7SpendingErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/spending/billing-permissions', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const body = { ...parsed.body };
    delete body.grantedBy;
    try {
      const billingPermission = v7Spending.grantBillingPermission({
        ...body,
        grantedBy: ownerIdForRequest(c) || 'instance-owner',
      });
      v7SpendingMutated();
      return c.json({ billingPermission }, 201);
    } catch (error) { return v7SpendingErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/spending/billing-permissions/:id/revoke', (c) => {
    try {
      const billingPermission = v7Spending.revokeBillingPermission(c.req.param('id'));
      v7SpendingMutated();
      return c.json({ billingPermission });
    } catch (error) { return v7SpendingErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/spending/unattended-profiles', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    if (typeof parsed.body.id !== 'string' || !parsed.body.id.trim()) {
      return c.json({ error: 'profile id is required', code: 'v7/invalid-body' }, 400);
    }
    try {
      const profile = v7Spending.setUnattendedProfile(parsed.body.id, {
        ...(parsed.body.additionalPaidLimitMinor !== undefined
          ? { additionalPaidLimitMinor: parsed.body.additionalPaidLimitMinor } : {}),
      });
      v7SpendingMutated();
      return c.json({ profile }, 201);
    } catch (error) { return v7SpendingErrorResponse(c, error); }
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
  }); registerV7ReliabilityDiagnosticsRoute(app, { db, v7Runtime, now: v7NowFn }); registerV7GovernanceDiagnosticsRoute(app, { db, v7Runtime, v7Spending, v7StopControl, now: v7NowFn }); registerV7ContextGovernanceDiagnosticsRoute(app, { db, now: v7NowFn }); // B4-SLICE GET-only read-only diagnostics; central owner gate; no automatic action; C1-SLICE consolidated governance diagnostics (GET-only, central owner gate, no automatic action); C3-SLICE context provenance/revocation/redaction diagnostics (GET-only, central owner gate, no automatic action)

  // ---- C2 hardware intelligence routes -------------------------------------
  // GET evaluation is read-only. POST /evaluate (and the explicit profile
  // change) additionally run the opt-in, default-OFF hardware idle-model
  // release executor when SHALL_V7_HARDWARE_UNLOAD=1: the response returns
  // immediately, the unload itself is bounded and its result/audit is stored.
  const v7HardwarePayload = (report) => v7AnnotateHardwareReport(report, v7HostFactsCache ? v7LastHostFactsSnapshot : null);
  app.get('/api/v1/v7/hardware', (c) => {
    try { return c.json({ hardware: v7HardwarePayload(v7Runtime.evaluateHardware()) }); } catch (error) { return v7ErrorResponse(c, error); }
  });
  app.post('/api/v1/v7/hardware/evaluate', (c) => {
    try { return c.json({ hardware: v7HardwarePayload(v7Runtime.evaluateHardware(undefined, { releaseIdle: true })) }); } catch (error) { return v7ErrorResponse(c, error); }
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
  // V7.1 P1-08 owner-only read-only Context Quality (central gate + handler both recheck owner).
  registerV7ContextQualityRoute(app, { databasePath, db, now: v7NowFn, isOwner: authIsInstanceOwner }); registerV7PowerRecoveryRoute(app, { powerRecoveryInput, now: v7NowFn, isOwner: authIsInstanceOwner }); registerV7OwnerReadinessDiagnosticsRoute(app, { db, now: v7NowFn }); // V10 PWR-01/03/05/09 owner-only READ-ONLY trusted-input status route; E4-SLICE owner-only read-only owner-readiness blocker diagnostics
  registerV7ProjectHealthRoute(app, { databasePath, db, now: v7NowFn, principalAuthz });
  registerV7ProjectGraphRoute(app, { databasePath, db, now: v7NowFn, principalAuthz });
  // ---- V7.1 P0-11 egress runtime owner routes ------------------------------
  // Strictly instance-owner-only. The central auth gate already returns 401
  // for a signed-out caller and 403 authz/route-not-wired for a signed-in
  // non-owner; the handler re-derives the same owner without trusting any
  // request field. `approvedBy`/`revokedBy`/`declaredBy` are always the
  // server-derived actor. Ledger/approval/classification views are
  // content-free metadata only (no prompt, attachment or context text).
  const v7EgActor = (c) => {
    const authContext = c.get('authContext') ?? null;
    if (authContext && !authIsInstanceOwner(authContext)) return null;
    return { userId: authContext?.principal?.userId ?? bootstrap.owner.id, accountId: authContext?.principal?.accountId ?? null };
  };
  const v7EgDenyOwner = (c) => c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
  const v7EgError = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'egress_runtime/error';
    let status = Number.isInteger(error?.status) ? error.status : 500;
    if (!Number.isInteger(error?.status)) {
      if (code.endsWith('/approval_not_found') || code.endsWith('/classification_not_found') || code.endsWith('/prompt_not_found') || code.endsWith('/work_item_not_found')) status = 404;
      else if (code.startsWith('egress_policy/') || code.startsWith('egress_runtime/')) status = 400;
    }
    return c.json({ error: error?.message ?? 'egress runtime error', code }, status);
  };

  app.get('/api/v1/v7/egress/status', (c) => {
    const actor = v7EgActor(c); if (!actor) return v7EgDenyOwner(c);
    try { return c.json(v7Egress.status()); } catch (error) { return v7EgError(c, error); }
  });
  app.get('/api/v1/v7/egress/policy', (c) => {
    const actor = v7EgActor(c); if (!actor) return v7EgDenyOwner(c);
    try { return c.json(v7Egress.getPolicy()); } catch (error) { return v7EgError(c, error); }
  });
  app.post('/api/v1/v7/egress/policy', async (c) => {
    const actor = v7EgActor(c); if (!actor) return v7EgDenyOwner(c);
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    const input = parsed.body.policy !== undefined ? parsed.body.policy : parsed.body;
    try { return c.json(v7Egress.setPolicy(input, actor)); } catch (error) { return v7EgError(c, error); }
  });
  app.get('/api/v1/v7/egress/approvals', (c) => {
    const actor = v7EgActor(c); if (!actor) return v7EgDenyOwner(c);
    try { const approvals = v7Egress.listApprovals(); return c.json({ total: approvals.length, approvals }); } catch (error) { return v7EgError(c, error); }
  });
  app.post('/api/v1/v7/egress/approvals', async (c) => {
    const actor = v7EgActor(c); if (!actor) return v7EgDenyOwner(c);
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json({ approval: v7Egress.approve(parsed.body, actor) }, 201); } catch (error) { return v7EgError(c, error); }
  });
  app.post('/api/v1/v7/egress/approvals/:id/revoke', async (c) => {
    const actor = v7EgActor(c); if (!actor) return v7EgDenyOwner(c);
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Egress.revoke(c.req.param('id'), actor, parsed.body.reason)); } catch (error) { return v7EgError(c, error); }
  });
  app.get('/api/v1/v7/egress/classifications', (c) => {
    const actor = v7EgActor(c); if (!actor) return v7EgDenyOwner(c);
    try { const classifications = v7Egress.listClassifications(); return c.json({ total: classifications.length, classifications }); } catch (error) { return v7EgError(c, error); }
  });
  app.post('/api/v1/v7/egress/classifications', async (c) => {
    const actor = v7EgActor(c); if (!actor) return v7EgDenyOwner(c);
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json({ classification: v7Egress.declareClassification(parsed.body, actor) }, 201); } catch (error) { return v7EgError(c, error); }
  });
  app.post('/api/v1/v7/egress/classifications/:id/revoke', (c) => {
    const actor = v7EgActor(c); if (!actor) return v7EgDenyOwner(c);
    try { return c.json(v7Egress.revokeClassification(c.req.param('id'), actor)); } catch (error) { return v7EgError(c, error); }
  });
  app.get('/api/v1/v7/egress/ledger', (c) => {
    const actor = v7EgActor(c); if (!actor) return v7EgDenyOwner(c);
    try { return c.json(v7Egress.listLedger({ limit: c.req.query('limit') })); } catch (error) { return v7EgError(c, error); }
  });

  // ---- V7.1 P0-03 execution policy runtime owner routes ---------------------
  // Strictly instance-owner-only. The central auth gate already returns 401
  // for a signed-out caller and 403 authz/route-not-wired for a signed-in
  // non-owner; the handler re-derives the same owner without trusting any
  // request field (actor/issuedBy/accountId are server-derived). Tampered
  // state answers 503 and fails evaluations closed.
  const v7PolActor = (c) => {
    const authContext = c.get('authContext') ?? null;
    if (authContext && !authIsInstanceOwner(authContext)) return null;
    return { userId: authContext?.principal?.userId ?? bootstrap.owner.id, accountId: authContext?.principal?.accountId ?? null };
  };
  const v7PolDenyOwner = (c) => c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
  const v7PolError = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'execution_policy/error';
    let status = Number.isInteger(error?.status) ? error.status : null;
    if (status === null) {
      if (code === 'execution_policy/state_corrupt' || code === 'execution_policy/history_corrupt') status = 503;
      else if (code.endsWith('_not_found')) status = 404;
      else if (code.endsWith('_exists')) status = 409;
      else if (/(policy_|grant_|approval_|invalid_|operation_|role_|unattended_|cost_|classification_|destination_|tool_|provider_|account_|membership_|device_|boundary_|resource_|project_|workspace_)/.test(code)) status = 400;
      else status = 500;
    }
    return c.json({
      error: error?.message ?? 'execution policy runtime error', code,
      ...((code === 'execution_policy/state_corrupt' || code === 'execution_policy/history_corrupt') ? { corrupt: true } : {}),
    }, status);
  };

  app.get('/api/v1/v7/policy/status', (c) => {
    const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c);
    try { return c.json(v7Policy.status()); } catch (error) { return v7PolError(c, error); }
  }); app.get('/api/v1/v7/policy/history', (c) => { const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c); try { return c.json(v7Policy.history({ limit: c.req.query('limit'), order: c.req.query('order') })); } catch (error) { return v7PolError(c, error); } });
  app.get('/api/v1/v7/policy/rules', (c) => {
    const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c);
    try { return c.json(v7Policy.listRules()); } catch (error) { return v7PolError(c, error); }
  });
  app.post('/api/v1/v7/policy/rules', async (c) => {
    const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Policy.addRule(parsed.body, { ...actor, source: 'api' }), 201); } catch (error) { return v7PolError(c, error); }
  });
  app.get('/api/v1/v7/policy/grants', (c) => {
    const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c);
    try { return c.json(v7Policy.listGrants()); } catch (error) { return v7PolError(c, error); }
  });
  app.post('/api/v1/v7/policy/grants', async (c) => {
    const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Policy.createGrant(parsed.body, { ...actor, source: 'api' }), 201); } catch (error) { return v7PolError(c, error); }
  });
  app.get('/api/v1/v7/policy/approvals', (c) => {
    const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c);
    try { return c.json(v7Policy.listApprovals()); } catch (error) { return v7PolError(c, error); }
  });
  app.post('/api/v1/v7/policy/approvals', async (c) => {
    const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Policy.createApproval(parsed.body, { ...actor, source: 'api' }), 201); } catch (error) { return v7PolError(c, error); }
  });
  app.post('/api/v1/v7/policy/revoke', async (c) => {
    const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Policy.revoke(parsed.body, { ...actor, source: 'api' })); } catch (error) { return v7PolError(c, error); }
  });
  app.post('/api/v1/v7/policy/account/switch', async (c) => {
    const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7Policy.switchOwnerAccount(parsed.body, { ...actor, source: 'api' })); } catch (error) { return v7PolError(c, error); }
  });
  app.post('/api/v1/v7/policy/reset', async (c) => {
    const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    if (parsed.body?.confirm !== true) return c.json({ error: 'reset requires confirm:true', code: 'execution_policy/reset_confirmation_required' }, 400);
    try { return c.json(v7Policy.reset({ ...actor, source: 'api' })); } catch (error) { return v7PolError(c, error); }
  });
  // V7.1 P0-02 execution boundary facade — owner-only read-only status.
  app.get('/api/v1/v7/boundary/status', (c) => {
    const actor = v7PolActor(c); if (!actor) return v7PolDenyOwner(c);
    if (!v7Boundary) return c.json({ schema: 'shall.executionBoundary.facade.v1', enabled: false, flagEnabled: false, flag: 'SHALL_V7_BOUNDARY_FACADE' });
    try { return c.json({ ...v7Boundary.status(), flagEnabled: true }); }
    catch (error) { return c.json({ error: error?.message ?? 'boundary status failed', code: error?.code ?? 'execution_boundary/status_failed' }, 500); }
  });

  // ---- V7.1 P0-09 stop / pause / drain / cancel / emergency runtime ---------
  // Strictly instance-owner-only: the central auth gate answers 401 for a
  // signed-out caller and 403 authz/route-not-wired for a signed-in non-owner;
  // the handlers below re-derive the owner from the session (never a body
  // field). Tampered durable state answers 503 and admission fails closed.
  const v7StopActor = (c) => {
    const authContext = c.get('authContext') ?? null;
    if (authContext && !authIsInstanceOwner(authContext)) return null;
    return {
      userId: authContext?.principal?.userId ?? bootstrap.owner.id,
      accountId: authContext?.principal?.accountId ?? null,
    };
  };
  const v7StopDenyOwner = (c) => c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
  const v7StopError = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'stop-control/error';
    return c.json({
      error: error?.message ?? 'stop control error',
      code,
      ...(error?.details && typeof error.details === 'object' && Object.keys(error.details).length
        ? { details: error.details } : {}),
      ...(code === 'stop_control/state_corrupt' ? { corrupt: true } : {}),
    }, v7StopControlErrorStatus(error));
  };
  // The linked emergency stop flag (EmergencyControlService) needs a DB-derived
  // authorization context. With auth configured that is the owner session;
  // with auth unconfigured we mint the same short-lived first-party bootstrap
  // owner session the /api/v1/emergency routes use and revoke it in `finally`.
  const v7StopWithContext = async (c, handler) => {
    let mintedSessionId = null;
    try {
      let context = c.get('authContext') ?? null;
      if (!context) {
        if (authRouteGateEnabled) return { ok: false, status: 401, code: 'emergency/context-required' };
        const minted = accountMigration.createSessionForUser({
          userId: bootstrap.owner.id, idleTtlMs: 300_000, absoluteTtlMs: 300_000,
        });
        mintedSessionId = minted.sessionId;
        context = principalAuthz.resolveSession(minted.token);
      }
      return { ok: true, value: await handler(context) };
    } finally {
      if (mintedSessionId) {
        try { accountMigration.revokeSession({ sessionId: mintedSessionId, reason: 'stop-control-emergency-bridge' }); }
        catch { /* best-effort cleanup; the token was never exposed */ }
      }
    }
  };
  // ONE linked legacy emergency stop per stop-control emergency barrier. The
  // idempotency key binds the ledger barrier to the existing stop flag, so a
  // repeated request returns the same stop: the barrier and the existing
  // freeze are one hold, not two independent holds.
  const v7StopEnsureLegacyEmergency = async (c, barrierId, reason) => {
    const out = await v7StopWithContext(c, async (context) => {
      const accountId = context.principal?.accountId;
      if (!accountId) throw new Error('no authenticated owner account for the linked emergency stop');
      const report = emergencyControl.requestStop({
        context,
        control: 'stop_all_managed_execution',
        scope: { type: 'account', id: accountId },
        reason: typeof reason === 'string' && reason.trim() ? reason.trim() : `stop-control emergency barrier ${barrierId}`,
        idempotencyKey: `${V7_STOP_CONTROL_EMERGENCY_IDEMPOTENCY_PREFIX}${barrierId}`,
      });
      return {
        stopId: report.stopId, control: report.control, scope: report.scope,
        status: report.status, idempotent: report.idempotent === true,
      };
    });
    if (!out.ok) return { error: 'an authenticated emergency context is required', code: out.code, status: out.status };
    return out.value;
  };
  // Releasing the ledger barrier also releases the one emergency stop that was
  // created for it. `force: true` is safe here because the stop-control ledger
  // has already enforced its own (stricter) task + unresolved-effect blockers.
  const v7StopResumeLegacyEmergencies = async (c, barrierIds, reason) => {
    const resumed = []; const warnings = [];
    if (!Array.isArray(barrierIds) || barrierIds.length === 0) return { resumed, warnings };
    let out;
    try {
      out = await v7StopWithContext(c, async (context) => {
        for (const barrierId of barrierIds) {
          const key = `${V7_STOP_CONTROL_EMERGENCY_IDEMPOTENCY_PREFIX}${barrierId}`;
          const row = db.prepare('SELECT id, status FROM emergency_stops WHERE idempotency_key = ?').get(key) ?? null;
          if (!row || row.status === 'resumed') continue;
          try {
            emergencyControl.resumeStop({
              context, stopId: row.id,
              reason: typeof reason === 'string' && reason.trim() ? reason.trim() : 'stop-control barrier resumed',
              force: true,
            });
            resumed.push(row.id);
          } catch (error) {
            warnings.push({ stopId: row.id, code: error?.code ?? 'emergency/resume-failed', message: error?.message ?? String(error) });
          }
        }
        return true;
      });
    } catch (error) {
      warnings.push({ code: error?.code ?? 'emergency/resume-failed', message: error?.message ?? String(error) });
      return { resumed, warnings };
    }
    if (!out.ok) warnings.push({ code: out.code ?? 'emergency/context-required', message: 'an authenticated emergency context is required to release the linked emergency stop' });
    return { resumed, warnings };
  };

  app.get('/api/v1/v7/stop-control/status', (c) => {
    const actor = v7StopActor(c); if (!actor) return v7StopDenyOwner(c);
    try { return c.json(v7StopControl.status()); } catch (error) { return v7StopError(c, error); }
  });
  app.post('/api/v1/v7/stop-control/request', async (c) => {
    const actor = v7StopActor(c); if (!actor) return v7StopDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try {
      const result = v7StopControl.requestStop({ ...parsed.body, actor: actor.userId });
      let legacyEmergency = null;
      if (result.barrier && result.barrier.kind === 'emergency' && result.barrierId) {
        try { legacyEmergency = await v7StopEnsureLegacyEmergency(c, result.barrierId, parsed.body.reason); }
        catch (error) {
          legacyEmergency = { error: error?.message ?? 'linked emergency stop request failed', code: error?.code ?? 'emergency/error' };
        }
      }
      return c.json({ ...result, legacyEmergency }, result.changed ? 201 : 200);
    } catch (error) { return v7StopError(c, error); }
  });
  app.post('/api/v1/v7/stop-control/ack', async (c) => {
    const actor = v7StopActor(c); if (!actor) return v7StopDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7StopControl.recordAck(parsed.body)); } catch (error) { return v7StopError(c, error); }
  });
  app.post('/api/v1/v7/stop-control/outcome', async (c) => {
    const actor = v7StopActor(c); if (!actor) return v7StopDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7StopControl.reportOutcome(parsed.body)); } catch (error) { return v7StopError(c, error); }
  });
  app.post('/api/v1/v7/stop-control/effect', async (c) => {
    const actor = v7StopActor(c); if (!actor) return v7StopDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7StopControl.recordEffect(parsed.body)); } catch (error) { return v7StopError(c, error); }
  });
  app.post('/api/v1/v7/stop-control/reconcile', async (c) => {
    const actor = v7StopActor(c); if (!actor) return v7StopDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7StopControl.reconcileEffect(parsed.body, actor.userId)); } catch (error) { return v7StopError(c, error); }
  });
  app.post('/api/v1/v7/stop-control/sweep', (c) => {
    const actor = v7StopActor(c); if (!actor) return v7StopDenyOwner(c);
    try { return c.json(v7StopControl.sweep()); } catch (error) { return v7StopError(c, error); }
  });
  app.post('/api/v1/v7/stop-control/preview-resume', async (c) => {
    const actor = v7StopActor(c); if (!actor) return v7StopDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7StopControl.previewResume(parsed.body)); } catch (error) { return v7StopError(c, error); }
  });
  app.post('/api/v1/v7/stop-control/resume', async (c) => {
    const actor = v7StopActor(c); if (!actor) return v7StopDenyOwner(c);
    const parsed = await v7JsonBody(c); if (!parsed.ok) return v7BadBody(c);
    try {
      const result = v7StopControl.resume(parsed.body, actor.userId);
      const legacy = await v7StopResumeLegacyEmergencies(c, result.releasedBarrierIds, parsed.body.reason);
      return c.json({ ...result, legacyEmergency: legacy });
    } catch (error) { return v7StopError(c, error); }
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
    if (v7BoundaryFacadeOn) {
      const bodySha256 = v7SinkBodySha256(parsed.body ?? {});
      const gate = await v7SinkGate(c, { kind: 'backup_security_set', operationKey: `backup-security:${bodySha256.slice(0, 24)}`, classification: 'confidential', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/security', bodySha256 } });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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
    if (v7BoundaryFacadeOn) {
      const stagingId = c.req.param('stagingId');
      const body = parsed.body ?? {};
      const target = body.target === undefined ? 'restore-dir' : body.target;
      const gate = await v7SinkGate(c, { kind: 'backup_restore_commit', operationKey: `backup-commit:${stagingId}`, classification: target === 'live' ? 'confidential' : 'internal', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/staging/:stagingId/commit', stagingId, target: typeof target === 'string' ? target : null, confirm: body.confirm === true, bodySha256: v7SinkBodySha256(body) }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
    try { return c.json(v7ContextBackup.backups.commit(c.req.param('stagingId'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/staging/:stagingId/discard', async (c) => {
    if (v7BoundaryFacadeOn) {
      const stagingId = c.req.param('stagingId');
      const blocker = await v7SinkGate(c, { kind: 'backup_discard_staging', operationKey: `backup-discard:${stagingId}`, classification: 'confidential', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/staging/:stagingId/discard', stagingId } });
      if (!blocker.allowed) return v7SinkBlocked(c, blocker);
    }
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
    if (v7BoundaryFacadeOn) {
      const body = parsed.body ?? {};
      const gate = await v7SinkGate(c, { kind: 'backup_retention_apply', operationKey: `backup-retention-apply:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'internal', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/retention/apply', bodySha256: v7SinkBodySha256(body) }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
    try { return c.json(v7ContextBackup.backups.applyRetention(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups', (c) => {
    try { return c.json(v7ContextBackup.backups.list()); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    if (v7BoundaryFacadeOn) {
      const bodySha256 = v7SinkBodySha256(parsed.body ?? {});
      const gate = await v7SinkGate(c, { kind: 'backup_create', operationKey: `backup-create:${bodySha256.slice(0, 24)}`, classification: 'internal', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups', bodySha256 } });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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
    if (v7BoundaryFacadeOn) {
      const backupId = c.req.param('id');
      const bodySha256 = v7SinkBodySha256(parsed.body ?? {});
      const gate = await v7SinkGate(c, { kind: 'backup_stage', operationKey: `backup-stage:${backupId}:${bodySha256.slice(0, 24)}`, classification: 'confidential', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/:id/stage', backupId, bodySha256 } });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
    try { return c.json(v7ContextBackup.backups.stage(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });

  app.post('/api/v1/v7/hardware/profile', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json({ hardware: v7HardwarePayload(v7Runtime.setHardwareProfile(parsed.body.profile)) }); } catch (error) { return v7ErrorResponse(c, error); }
  });

  // ---- V7 C1 Night Shift ---------------------------------------------------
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
  // V7.1 P0-02: Mission Control / morning-report routes and their decoration
  // moved to missionControlRoutes.js / missionControlUseCases.js. The shared
  // orchestration query normalization, error envelope and JSON body helper
  // come from the Mission Control presenter instance (one definition shared
  // with the Night Shift routes below).
  const missionControlPresenter = createMissionControlPresenter({ v7JsonBody });
  const { v7OrchError, v7OrchQuery, v7OrchBody } = missionControlPresenter;
  registerMissionControlRoutes(app, {
    useCases: missionControlUseCases, presenter: missionControlPresenter, orchestration: v7Orchestration,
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
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'remote_control_pairing_begin', operationKey: `rc-pairing-begin:${v7SinkBodySha256(parsed.body).slice(0, 24)}`, classification: 'internal', destination: { id: 'local:remote-control', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/remote-control/pairings', scopes: Array.isArray(parsed.body.scopes) ? parsed.body.scopes.filter((entry) => typeof entry === 'string').slice(0, 20) : [], labelSha256: v7SinkBodySha256(String(parsed.body.label ?? '')), bodySha256: v7SinkBodySha256(parsed.body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const pairingId = c.req.param('pairingId'); const gate = await v7SinkGate(c, { kind: 'remote_control_pairing_cancel', operationKey: `rc-pairing-cancel:${pairingId}`, classification: 'internal', destination: { id: 'local:remote-control', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/remote-control/pairings/:pairingId/cancel', pairingId } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'remote_control_pairing_claim', operationKey: `rc-pairing-claim:${pairingId}`, classification: 'confidential', destination: { id: 'local:remote-control', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/remote-control/pairings/:pairingId/claim', pairingId, proofKind: proof.qrPayload ? 'qr' : 'manual', deviceSha256: v7SinkBodySha256(body.device ?? null) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'remote_control_pairing_confirm', operationKey: `rc-pairing-confirm:${pairingId}:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'confidential', destination: { id: 'local:remote-control', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/remote-control/pairings/:pairingId/confirm', pairingId, scopes: Array.isArray(body.scopes) ? body.scopes.filter((entry) => typeof entry === 'string').slice(0, 20) : null, bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'remote_control_device_revoke', operationKey: `rc-device-revoke:${deviceId}`, classification: 'internal', destination: { id: 'local:remote-control', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/remote-control/devices/:deviceId/revoke', deviceId, reasonSha256: v7SinkBodySha256(String(parsed.body.reason ?? '')) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'remote_control_credential_revoke', operationKey: `rc-credential-revoke:${credentialId}`, classification: 'internal', destination: { id: 'local:remote-control', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/remote-control/credentials/:credentialId/revoke', credentialId, deviceId: credentialRow?.deviceId ?? null, bodySha256: v7SinkBodySha256(parsed.body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'remote_control_command_ack', operationKey: `rc-command-ack:${body.deviceId}:${c.req.param('clientCommandId')}:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'internal', destination: { id: 'local:remote-control', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/remote-control/commands/:clientCommandId/ack', deviceId: body.deviceId, clientCommandId: c.req.param('clientCommandId'), outcome: typeof body.outcome === 'string' ? body.outcome.slice(0, 64) : null, bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
          const headers = { 'content-type': 'application/json', 'x-shall-execution-boundary': 'mobile' };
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
      if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'remote_control_command_reject', operationKey: `rc-command-reject:${deviceId}:${clientCommandId}:${v7SinkBodySha256(reason).slice(0, 24)}`, classification: 'internal', destination: { id: 'local:remote-control', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/remote-control/command-inbox/:deviceId/:clientCommandId/reject', deviceId, clientCommandId, reasonSha256: v7SinkBodySha256(reason) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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

  // V7 B2 (provider inventory/routing) + B3 (Auto Team) owner HTTP surface.
  // The 55 routes moved verbatim to v7RoutingTeamRoutes.js (APPJS-EXTRACTION-1);
  // this call stays at the original sequence point so Hono order is unchanged.
  // Auto Team explain remains immediately after the last routing/team route.
  registerV7RoutingTeamRoutes(app, { v7RoutingTeam, v7JsonBody, v7BadBody });
  registerAutoTeamExplainRoute(app); // B3-SLICE GET-only read-only plan/eligibility explanation; owner gate, no state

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

  // =========================================================================
  // V7.1 P0-01/P0-05 — lifecycle integration (owner-only, local git only).
  // Every route is behind the existing central auth gate (signed-out 401,
  // signed-in non-owner 403) and the writes re-derive the owner actor. The
  // lifecycle candidate is enqueued on the owner-supplied canonical local
  // repository + target branch; integrate claims the single writer token,
  // runs real disposable-worktree git + allowlisted combined checks on the
  // exact integrated commit, and only then updates the local branch ref and
  // records the terminal delivered lifecycle state.
  // =========================================================================
  const v7IntError = (c, error) => {
    if (error instanceof V7LifecycleError) return v7LcError(c, error);
    const code = typeof error?.code === 'string' ? error.code : 'integration/error';
    const status = error instanceof LifecycleIntegrationError ? v7IntegrationErrorStatus(error)
      : (code.startsWith('integration') ? 409 : 500);
    const details = error?.details && typeof error.details === 'object' && Object.keys(error.details).length ? { details: error.details } : {};
    return c.json({ error: error?.message ?? 'integration error', code, ...details }, status);
  };
  app.get('/api/v1/v7/lifecycle/runs/:runId/integration/status', (c) => {
    try { return c.json(v7Integration.status(c.req.param('runId'))); } catch (error) { return v7IntError(c, error); }
  });
  const v7IntPost = (handler) => async (c) => {
    const actor = v7LcActor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    const parsed = await v7LcBody(c);
    if (parsed.error) return parsed.error;
    try { return c.json(handler(c.req.param('runId'), parsed.body, actor)); } catch (error) { return v7IntError(c, error); }
  };
  app.post('/api/v1/v7/lifecycle/runs/:runId/integration/enqueue', v7IntPost((runId, body, actor) => v7Integration.enqueue(runId, body, { actor })));
  app.post('/api/v1/v7/lifecycle/runs/:runId/integration/integrate', v7IntPost((runId, body, actor) => v7Integration.integrate(runId, body, { actor }))); app.post('/api/v1/v7/lifecycle/runs/:runId/integration/approve', v7IntPost((runId, body, actor) => v7Integration.approve(runId, body, { actor })));
  app.post('/api/v1/v7/lifecycle/runs/:runId/integration/lease', v7IntPost((runId, body, actor) => v7Integration.lease(runId, body, { actor }))); app.post('/api/v1/v7/lifecycle/runs/:runId/integration/release-resources', v7IntPost((runId, body, actor) => v7Integration.releaseResources(runId, body, { actor })));
  app.post('/api/v1/v7/lifecycle/runs/:runId/integration/requeue', v7IntPost((runId, body, actor) => v7Integration.requeue(runId, body, { actor })));
  app.post('/api/v1/v7/lifecycle/runs/:runId/integration/reject', v7IntPost((runId, body, actor) => v7Integration.reject(runId, body, { actor })));

  // =========================================================================
  // W787 — owner-only Local CI evidence / policy / status HTTP surface.
  // Central auth gate: signed-out 401, signed-in non-owner 403 (explicit
  // branch above); handlers re-check the owner session principal and derive
  // the actor from the session (never from the request body).
  // =========================================================================
  registerLocalCIEvidenceRoutes(app, {
    store: v7LocalCIEvidenceStore, provider: v7LocalCIGateProvider,
    isInstanceOwner: authIsInstanceOwner, ownerUserId: bootstrap.owner.id,
    authGateEnabled: () => authRouteGateEnabled,
  });

  // =========================================================================
  // W805 — owner-only integration-queue merge train runtime route.
  // Same central auth branch as the rest of `/api/v1/v7/local-ci/`: signed-out
  // 401 at the session gate, signed-in non-owner 403. The actor is always the
  // verified session principal. The body is strictly bounded to the local
  // target + the CURRENT queue writer lease; policy, evidence, reviews,
  // authorization, commands and runner are server-side provider inputs only.
  // =========================================================================
  app.post('/api/v1/v7/local-ci/merge-train/run', async (c) => {
    const actor = v7LcActor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    const parsed = await readMergeTrainBody(c);
    if (parsed.error) return c.json({ error: parsed.message, code: parsed.code }, parsed.status);
    try { return c.json(await v7Integration.runLocalMergeTrain(parsed.body, { actor })); }
    catch (error) { return v7IntError(c, error); }
  });
  registerMergeTrainReviewRoute(app, { integration: v7Integration, actorFor: v7LcActor, errorFor: v7IntError });
  app.get('/api/v1/v7/local-ci/merge-train/status', (c) => {
    const actor = v7LcActor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    try { return c.json(v7Integration.mergeTrainStatus({ actor })); }
    catch (error) { return v7IntError(c, error); }
  });

  // P0-GLOBAL-SWARM-ADMISSION (W794) — owner-only status + revoke routes (token-free responses).
  registerGlobalSwarmAdmissionRoutes(app, {
    admission: v7GlobalSwarmAdmission, mode: v7GlobalSwarmAdmissionMode,
    isInstanceOwner: authIsInstanceOwner, ownerUserId: bootstrap.owner.id,
    authGateEnabled: () => authRouteGateEnabled,
  });

  // V7.1 P0-02 — prompt queue orchestration lives in promptQueueOperations.js
  // (no SQL/HTTP), SQL in promptQueueRepository.js and response shaping in
  // promptQueuePresenter.js. promptQueueRoutes.js only validates/authorizes
  // the transport request and calls one operation. The central auth gate
  // still runs before every handler.
  const promptQueueOperationsRaw = createPromptQueueOperations({
    repository: promptQueueRepository, queue: promptQueue, scheduler, goals, bootstrap,
    permissions, conversations, traceability, progress, promptRevisions, backlogs, moveWorkItem,
    v7Policy, v7Boundary, v7BoundaryFacadeOn, authIsInstanceOwner, principalAuthz, authzAccessibleIds,
    parseToolSelectionInput, readToolSelection, validateToolSelection, toolSelectionsEqual,
    pickConversationModel, createExecutionContext, persistExecutionContext, pushStep, renderMarkdownSafe,
    get enabledPluginTools() { return enabledPluginTools; },
  });
  // V7.1 P0-09: admission wrappers for createPrompt/retryPrompt consult the
  // stop-control ledger and the existing EmergencyControlService stop flag.
  const promptQueueOperations = v7StopControl.wrapPromptQueueOperations(promptQueueOperationsRaw);
  registerPromptQueueRoutes(app, {
    promptQueueOperations, presenter: promptQueuePresenter,
    scopedProject, explicitProject, ownerIdForRequest, bootstrap, promptSteer: v7PromptSteer,
  });
  // --- Project deletion: unlink (records only) or delete (records + files).
  // Linked repos are read-only imports and are NEVER touched on disk. ---
  app.delete('/api/v1/projects/:id', async (c) => {
    const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(c.req.param('id'));
    if (!p) return c.json({ error: 'not found' }, 404);
    const mode = c.req.query('mode') === 'files' ? 'files' : 'unlink';
    if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'project_delete', operationKey: `project-delete:${p.id}:${mode}`, classification: 'confidential', destination: { id: 'local:project', locality: 'local' }, details: { version: 1, route: 'DELETE /api/v1/projects/:id', projectId: p.id, mode } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
    if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'project_team_apply', operationKey: `project-team:${id}:${v7SinkBodySha256(b).slice(0, 24)}`, classification: 'internal', destination: { id: 'local:project', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/projects/:id/team', projectId: id, template: typeof b.template === 'string' ? b.template.slice(0, 64) : null, bodySha256: v7SinkBodySha256(b) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
  // portable project context. Applies to Vanthor itself. ---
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
    if (scope.error) return c.json({ error: scope.error }, scope.status); if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'knowledge_create', operationKey: `knowledge-create:${v7SinkBodySha256(body).slice(0, 24)}`, projectId: scope.projectId, classification: typeof body.classification === 'string' && body.classification ? body.classification : 'internal', destination: { id: 'local:knowledge', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/knowledge', category: typeof body.category === 'string' ? body.category.slice(0, 64) : null, bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
    const record = db.prepare('SELECT id, classification FROM knowledge_records WHERE id = ? AND project_id = ?')
      .get(c.req.param('id'), scope.projectId);
    if (!record) return c.json({ error: 'knowledge record not found in the explicit project' }, 404);
    if (v7BoundaryFacadeOn) {
      const gate = await v7SinkGate(c, { kind: 'knowledge_verify', operationKey: `knowledge-verify:${record.id}`, projectId: scope.projectId, classification: record.classification || 'internal', destination: { id: 'local:knowledge', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/knowledge/:id/verify', recordId: record.id, evidenceSha256: v7SinkBodySha256(String(body.evidence ?? '')) } });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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
    if (body.projectId !== scope.projectId) return c.json({ error: 'package projectId must match the explicit projectId' }, 400); if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'knowledge_import', operationKey: `knowledge-import:${v7SinkBodySha256(body).slice(0, 24)}`, projectId: scope.projectId, classification: 'internal', destination: { id: 'local:knowledge', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/knowledge/import', bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
    if (scope.error) return c.json({ error: scope.error }, scope.status); if (v7BoundaryFacadeOn) { const gate = await v7KnowledgeSink(c, 'knowledge_update', `knowledge-update:${c.req.param('id')}:${v7SinkBodySha256(body).slice(0, 24)}`, scope, { route: 'PATCH /api/v1/knowledge/:id', recordId: c.req.param('id'), bodySha256: v7SinkBodySha256(body) }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (scope.error) return c.json({ error: scope.error }, scope.status); if (v7BoundaryFacadeOn) { const gate = await v7KnowledgeSink(c, `knowledge_${action}`, `knowledge-${action}:${c.req.param('id')}`, scope, { route: `POST /api/v1/knowledge/:id/${action}`, recordId: c.req.param('id') }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
      const actor = c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id;
      try { return c.json(fn(c.req.param('id'), scope.projectId, body, actor)); }
      catch (err) { return knowledgeError(c, err); }
    });
  }
  app.post('/api/v1/knowledge/:id/delete', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status); if (v7BoundaryFacadeOn) { const gate = await v7KnowledgeSink(c, 'knowledge_delete', `knowledge-delete:${c.req.param('id')}:${v7SinkBodySha256(body).slice(0, 24)}`, scope, { route: 'POST /api/v1/knowledge/:id/delete', recordId: c.req.param('id'), reasonSha256: v7SinkBodySha256(String(body.reason ?? '')) }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
    if (scope.error) return c.json({ error: scope.error }, scope.status); if (v7BoundaryFacadeOn) { const gate = await v7KnowledgeSink(c, 'knowledge_retention_set', `knowledge-retention:${c.req.param('id')}:${v7SinkBodySha256(body).slice(0, 24)}`, scope, { route: 'POST /api/v1/knowledge/:id/retention', recordId: c.req.param('id'), bodySha256: v7SinkBodySha256(body) }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
    if (scope.error) return c.json({ error: scope.error }, scope.status); if (v7BoundaryFacadeOn) { const gate = await v7KnowledgeSink(c, 'knowledge_retention_apply', `knowledge-retention-apply:${scope.projectId}:${body.dryRun === true ? 'dry' : 'apply'}`, scope, { route: 'POST /api/v1/knowledge/retention/apply', projectId: scope.projectId, dryRun: body.dryRun === true }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
    // V6.4 A09: verified session principal only; non-owner dispatch inputs are bounded (no body escalation; legacy runtime unchanged).
    const authContext = c.get('authContext') ?? null;
    const initiatorUserId = authContext?.principal?.userId ?? bootstrap.owner.id;
    const authenticatedNonOwner = Boolean(authContext && !authIsInstanceOwner(authContext));
    const category = body.category ?? 'B';
    if (authenticatedNonOwner) {
      if (!['A', 'B'].includes(category)) {
        return c.json({ error: 'a shared or non-owner execution is limited to free/existing-subscription categories A/B; it does not inherit the instance owner\'s budget authorization', code: 'execution/budget-not-inherited' }, 403);
      }
      if (body.permissionProfile === 'owner-authorized') {
        return c.json({ error: 'the owner-authorized permission profile is reserved to the instance owner; it cannot be self-granted by request body', code: 'execution/permission-escalation' }, 403);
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
    let directStopTaskId = null;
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
      // V7.1 P0-09 / W374-D1: the same stop-control ledger as prompts; work-item
      // project/workspace/account/agent scope; ledger task + cooperative AbortSignal.
      const stopTaskId = `execution:${ctx.executionId}`;
      let stopAdmission;
      try { stopAdmission = v7StopControl.beginDirectExecution({ taskId: stopTaskId, projectId: item.project_id,
        agentId: ctx.agentId ?? body.agentId ?? null, label: `work item ${item.id}` }); }
      catch (error) { return c.json({ error: error.message, code: error.code ?? 'stop/error' }, v7StopControlErrorStatus(error)); }
      if (!stopAdmission.admitted) return c.json(stopAdmission.body, stopAdmission.status);
      directStopTaskId = stopTaskId;
      // V7.1 P0-02: facade ON evaluates the work item as one immutable operation (policy/approval/spending)
      // before executor.dispatch; a deny writes no context/checkpoint/provider side effect.
      if (v7BoundaryFacadeOn && v7Boundary) {
        const boundaryDecision = v7Boundary.authorizeDirectExecute({
          workItem: item, ctx, provider: body.provider ?? 'codex', body,
          userId: initiatorUserId, sessionId: authContext?.session?.id ?? null,
        });
        if (!boundaryDecision || boundaryDecision.allowed !== true) {
          const code = boundaryDecision?.code ?? 'execution_boundary/denied';
          const message = boundaryDecision?.reasons?.[0]?.message ?? 'blocked by the execution boundary';
          v7StopControl.finishDirectExecution(directStopTaskId, { status: 'blocked' });
          directStopTaskId = null;
          return c.json({
            error: `Execution boundary blocked direct execution (${code}): ${message}`.slice(0, 1000),
            code,
            executionBoundary: boundaryDecision?.publicDecision ?? null,
            operationDigest: boundaryDecision?.operationDigest ?? null,
            promptCreated: false,
          }, 403);
        }
      }
      const result = await executor.dispatch({
        workItemId: item.id, provider: body.provider ?? 'codex', category,
        context: ctx, progress: () => {}, directExecute: true, signal: stopAdmission.signal,
        environmentMode: authenticatedNonOwner ? 'isolated' : 'legacy',
      });
      v7StopControl.finishDirectExecution(directStopTaskId, result);
      directStopTaskId = null;
      const code = result.status === 'completed' ? 200 : result.status === 'blocked' ? 403 : result.status === 'cancelled' ? 409 : result.status.startsWith('waiting') ? 202 : 500;
      return c.json(result, code);
    } catch (err) {
      if (directStopTaskId) v7StopControl.finishDirectExecution(directStopTaskId, { status: err?.name === 'AbortError' ? 'cancelled' : 'failed' });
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
    if (!query) return c.json({ error: 'query is required' }, 400); const discoverLimit = Math.min(body.limit ?? 10, 25); if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'model_discover', operationKey: `model-discover:${v7SinkBodySha256({ query, limit: discoverLimit }).slice(0, 24)}`, classification: 'internal', destination: v7ModelRegistryDestination('huggingface', 'https://huggingface.co'), remote: true, channel: 'tool_call', sourceKind: 'telemetry', sourceType: 'system', details: { version: 1, route: 'POST /api/v1/models/discover', querySha256: v7SinkBodySha256(query), limit: discoverLimit } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    const device = { totalMemBytes: totalmem(), freeDiskBytes: statfsSync('/').free };
    let candidates;
    try {
      candidates = await searchHuggingFace({ query: `${query} gguf`, limit: discoverLimit });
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
    const contextWindow = body.contextWindow === undefined ? DEFAULT_OLLAMA_LOAD_CONTEXT_WINDOW : body.contextWindow; if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'model_load', operationKey: `model-load:${String(body.name ?? '').slice(0, 160)}`, classification: 'internal', destination: { id: 'local:model-runtime', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/runtime/ollama/load', modelName: String(body.name ?? '').slice(0, 160), contextWindow, keepAlive: body.keepAlive ?? null } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    try {
      const loaded = await ollamaRuntime.loadModel(body.name, { contextWindow, keepAlive: body.keepAlive });
      modelRelease?.markLoadedByShall(body.name);
      return c.json(loaded);
    }
    catch (error) { return c.json({ error: error.message, code: error.code ?? 'runtime/error' }, runtimeErrorStatus(error)); }
  });
  app.post('/api/v1/runtime/ollama/unload', async (c) => {
    if (!ollamaRuntime) return runtimeUnavailable(c);
    const body = await c.req.json().catch(() => ({})); if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'model_unload', operationKey: `model-unload:${String(body.name ?? '').slice(0, 160)}`, classification: 'internal', destination: { id: 'local:model-runtime', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/runtime/ollama/unload', modelName: String(body.name ?? '').slice(0, 160) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
    if (v7BoundaryFacadeOn) {
      const modelName = String(body.name ?? '').slice(0, 160);
      const gate = await v7SinkGate(c, { kind: 'model_remove', operationKey: `model-remove:${modelName}`, classification: 'internal', destination: { id: 'local:model-runtime', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/runtime/ollama/remove', modelName, confirm: body.confirm === true } });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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

  app.post('/api/v1/models/sync-local', async (c) => { if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'model_sync_local', operationKey: 'model-sync-local', classification: 'internal', destination: { id: 'local:model-runtime', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/models/sync-local' } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    if (!ollamaRuntime) return runtimeUnavailable(c);
    try { return c.json(await modelMarketplace.syncInstalled()); }
    catch (error) { return c.json({ error: error.message, code: error.code ?? 'runtime/error' }, runtimeErrorStatus(error)); }
  });
  app.post('/api/v1/models/install', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const identifier = String(body.identifier ?? '').trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(identifier)) return c.json({ error: 'identifier must look like publisher/repo' }, 400);
    for (const j of installJobs.values()) if (j.identifier === identifier && j.status === 'running') return c.json({ error: 'install already running for this model', jobId: j.id }, 409);
    if (v7BoundaryFacadeOn) {
      const gate = await v7SinkGate(c, { kind: 'model_install', operationKey: `model-install:${identifier}`, classification: 'internal', destination: v7ModelRegistryDestination('ollama'), remote: true, channel: 'tool_call', sourceKind: 'telemetry', sourceType: 'system', details: { version: 1, route: 'POST /api/v1/models/install', identifier } });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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
  app.post('/api/v1/settings/models/sync', async (c) => { if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'model_sync_local', operationKey: 'settings-model-sync', classification: 'internal', destination: { id: 'local:model-runtime', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/settings/models/sync' } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
    const body = await c.req.json().catch(() => ({})); if (v7BoundaryFacadeOn) { const modelName = String(body?.name ?? body?.identifier ?? '').trim(); const gate = await v7SinkGate(c, { kind: 'model_install', operationKey: `settings-model-install:${modelName}`, classification: 'internal', destination: v7ModelRegistryDestination('ollama', 'https://registry.ollama.ai'), remote: true, channel: 'tool_call', sourceKind: 'telemetry', sourceType: 'system', details: { version: 1, route: 'POST /api/v1/settings/models/install', name: modelName } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
  app.post('/api/v1/settings/models/:name/toggle', async (c) => { if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'model_toggle', operationKey: `model-toggle:${c.req.param('name')}`, classification: 'internal', destination: { id: 'local:model-runtime', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/settings/models/:name/toggle', name: c.req.param('name') } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
          output_html: renderPromptOutputHtml(r) ?? (r.output_text ? (() => { try { return renderMarkdownSafe(r.output_text); } catch { return null; } })() : null),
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
  // V7.1 P0-01 — Goals use cases + HTTP transport live in goalUseCases.js /
  // goalRoutes.js. app.js keeps only this composition wiring: the real Goal
  // service, QueueForGoals port functions, auth actor adapter and error map.
  const goalUseCases = createGoalUseCases({
    goals, queueFail, workspaceLifecycle,
    getProject: (id) => db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(id),
    getWorkspace: (id) => db.prepare('SELECT id FROM workspaces WHERE id = ?').get(id),
    queue: {
      holdQueuedPromptsForGoal, releaseGoalHeldPrompts,
      holdPromptsForGoalAttach: promptQueue.holdPromptsForGoalAttach,
      releasePromptsForGoalDetach: promptQueue.releasePromptsForGoalDetach,
    },
  });
  registerGoalRoutes(app, {
    useCases: goalUseCases, actorFor: goalActorFor, errorResponse: promptQueuePresenter.queueErrorResponse,
    accessibleGoalIds: (authContext) => authzAccessibleIds(authContext, 'goal', 'read'),
  }); registerGoalEvidenceGateRoutes(app, { db, goals, actorFor: goalActorFor, isInstanceOwner: authIsInstanceOwner, authGateEnabled: () => authRouteGateEnabled, now: v7NowFn });

  // Vanthor Marketplace — Phase 1 asset registry routes, flag-gated OFF by default.
  if (process.env.SHALL_MARKETPLACE === '1') {
    registerMarketplaceRoutes(app, { db, actorFor: goalActorFor, authGateEnabled: () => authRouteGateEnabled, instanceOwnerUserId: bootstrap.owner.id });
  }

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
  //   GET    /api/v1/schedules/:id/history      append-only events + occurrence/run ledger (no query) or bounded keyset page (?limit=&cursor=)
  //   GET    /api/v1/schedules/:id/delivery     read-only queued-run blocker projection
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
    return promptQueuePresenter.queueErrorResponse(c, error);
  };
  const scheduleObjectBody = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {});
  const v7ScheduleSink = (c, kind, operationKey, details) => v7SinkGate(c, { kind, operationKey, classification: 'internal', destination: { id: 'local:schedule', locality: 'local' }, details: { version: 1, ...details } });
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
      if (v7BoundaryFacadeOn) { const gate = await v7ScheduleSink(c, 'schedule_create', `schedule-create:${v7SinkBodySha256({ body, headerKey: headerKey ?? null }).slice(0, 24)}`, { route: 'POST /api/v1/schedules', bodySha256: v7SinkBodySha256(body), idempotencyKeySha256: v7SinkBodySha256(String(headerKey ?? body.idempotencyKey ?? '')) }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const scheduleId = c.req.param('id'); const gate = await v7ScheduleSink(c, 'schedule_update', `schedule-update:${scheduleId}:${v7SinkBodySha256(body).slice(0, 24)}`, { route: 'PATCH /api/v1/schedules/:id', scheduleId, bodySha256: v7SinkBodySha256(body) }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
      if (v7BoundaryFacadeOn) { const scheduleId = c.req.param('id'); const gate = await v7ScheduleSink(c, 'schedule_pause', `schedule-pause:${scheduleId}`, { route: 'POST /api/v1/schedules/:id/pause', scheduleId }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
      return c.json({ schedule: schedules.pause({
        ...body, scheduleId: c.req.param('id'), actorId: scheduleActorFor(c),
      }) });
    } catch (error) { return scheduleErrorResponse(c, error); }
  });
  app.post('/api/v1/schedules/:id/resume', async (c) => {
    const body = scheduleObjectBody(await c.req.json().catch(() => ({})));
    try {
      if (v7BoundaryFacadeOn) { const scheduleId = c.req.param('id'); const gate = await v7ScheduleSink(c, 'schedule_resume', `schedule-resume:${scheduleId}`, { route: 'POST /api/v1/schedules/:id/resume', scheduleId }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
      return c.json({ schedule: schedules.resume({
        ...body, scheduleId: c.req.param('id'), actorId: scheduleActorFor(c),
      }) });
    } catch (error) { return scheduleErrorResponse(c, error); }
  });
  app.post('/api/v1/schedules/:id/skip', async (c) => {
    const body = scheduleObjectBody(await c.req.json().catch(() => ({})));
    try {
      if (v7BoundaryFacadeOn) { const scheduleId = c.req.param('id'); const gate = await v7ScheduleSink(c, 'schedule_skip', `schedule-skip:${scheduleId}:${v7SinkBodySha256(String(body.occurrenceId ?? '')).slice(0, 24)}`, { route: 'POST /api/v1/schedules/:id/skip', scheduleId, occurrenceIdSha256: v7SinkBodySha256(String(body.occurrenceId ?? '')) }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
      return c.json(schedules.skip({
        ...body, scheduleId: c.req.param('id'), actorId: scheduleActorFor(c),
      }));
    } catch (error) { return scheduleErrorResponse(c, error); }
  }); app.post('/api/v1/schedules/:id/run-now', createScheduleRunNowHandler({ schedules, actorFor: scheduleActorFor, errorResponse: scheduleErrorResponse, admitGate: async (c, body) => { if (!v7BoundaryFacadeOn) return null; const scheduleId = c.req.param('id'); const gate = await v7ScheduleSink(c, 'schedule_run_now', `schedule-run-now:${scheduleId}:${v7SinkBodySha256(String(body.idempotencyKey ?? '')).slice(0, 24)}`, { route: 'POST /api/v1/schedules/:id/run-now', scheduleId, idempotencyKeySha256: v7SinkBodySha256(String(body.idempotencyKey ?? '')) }); return gate.allowed ? null : v7SinkBlocked(c, gate); } })); app.post('/api/v1/schedules/:id/approval-request', createScheduleApprovalRequestHandler({ schedules, actorFor: scheduleActorFor, errorResponse: scheduleErrorResponse, admitGate: async (c, body) => { if (!v7BoundaryFacadeOn) return null; const scheduleId = c.req.param('id'); const gate = await v7ScheduleSink(c, 'schedule_approval_request', `schedule-approval-request:${scheduleId}:${randomUUID()}`, { route: 'POST /api/v1/schedules/:id/approval-request', scheduleId, bodySha256: v7SinkBodySha256(body) }); return gate.allowed ? null : v7SinkBlocked(c, gate); } })); app.post('/api/v1/schedules/:id/approval-revoke', createScheduleApprovalRevokeHandler({ schedules, actorFor: scheduleActorFor, errorResponse: scheduleErrorResponse, admitGate: async (c, body) => { if (!v7BoundaryFacadeOn) return null; const scheduleId = c.req.param('id'); const gate = await v7ScheduleSink(c, 'schedule_approval_revoke', `schedule-approval-revoke:${scheduleId}:${v7SinkBodySha256(body).slice(0, 24)}`, { route: 'POST /api/v1/schedules/:id/approval-revoke', scheduleId, runId: body.runId, approvalId: body.approvalId }); return gate.allowed ? null : v7SinkBlocked(c, gate); } })); app.post('/api/v1/schedules/:id/retry', createScheduleRetryHandler({ schedules, actorFor: scheduleActorFor, errorResponse: scheduleErrorResponse })); // B1 owner run-now approval REQUEST: creates one pending ApprovalService row bound to the exact schedule plan; never approves, queues or executes
  const scheduleDeleteHandler = async (c) => {
    const body = scheduleObjectBody(await c.req.json().catch(() => ({})));
    try {
      if (v7BoundaryFacadeOn) { const scheduleId = c.req.param('id'); const gate = await v7ScheduleSink(c, 'schedule_delete', `schedule-delete:${scheduleId}`, { route: 'DELETE /api/v1/schedules/:id', scheduleId }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
      return c.json({
        deleted: true,
        schedule: schedules.delete({ ...body, scheduleId: c.req.param('id'), actorId: scheduleActorFor(c) }),
      });
    } catch (error) { return scheduleErrorResponse(c, error); }
  };
  app.delete('/api/v1/schedules/:id', scheduleDeleteHandler);
  app.post('/api/v1/schedules/:id/delete', scheduleDeleteHandler);
  app.get('/api/v1/schedules/:id/history', (c) => {
    try { c.header('cache-control', 'no-store');
      return c.json(schedules.history({ scheduleId: c.req.param('id'), actorId: scheduleActorFor(c), query: new URL(c.req.url).searchParams }));
    } catch (error) { return scheduleErrorResponse(c, error); }
  });
  app.get('/api/v1/schedules/:id/delivery', (c) => { try { c.header('cache-control', 'no-store'); return c.json(schedules.delivery({ scheduleId: c.req.param('id'), actorId: scheduleActorFor(c), query: new URL(c.req.url).searchParams, executorEnabled: autoRunSchedules === true, executorTimerActive: Boolean(scheduleTickTimer) })); } catch (error) { return scheduleErrorResponse(c, error); } });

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
  app.post('/api/v1/remote/revoke-all', async (c) => {
    if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'remote_session_revoke_all', operationKey: 'remote-session-revoke-all', classification: 'internal', destination: { id: 'local:remote', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/remote/revoke-all' } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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

    const invokeExistingAction = async () => {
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
    };

    return runV7PluginActionWiring({ enabled: v7BoundaryFacadeExplicit, c, pluginId: id, actionId, params: params ?? {}, hostMetadata: pluginActionHostMetadata, v7SinkGate, v7Boundary, v7SinkBlocked, invoke: invokeExistingAction });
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
    execution_boundary_denied: 403,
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
<title>${pluginConnectionEscape(title)} — ${pluginConnectionEscape(brand.appName)}</title>
<style>body{font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;padding:40px 16px;background:#f6f6f4;color:#1c1c1a}main{max-width:560px;margin:0 auto;background:#fff;border:1px solid #ddd;border-radius:14px;padding:28px}h1{font-size:20px;margin:0 0 12px}a{color:#0a5bd3}</style>
</head><body><main><h1>${pluginConnectionEscape(title)}</h1><p>${pluginConnectionEscape(message)}</p><p>${pluginConnectionEscape(detail)}</p>
<p><a href="${pluginConnectionEscape(safeRoute)}">Return to ${pluginConnectionEscape(brand.appName)}</a></p></main></body></html>`, httpStatus);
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
      if (v7BoundaryFacadeOn) {
        const gate = await v7SinkGate(c, { kind: 'plugin_connection_begin', operationKey: `plugin-connection:begin:${providerId}:${resolved.scope.workspaceId}`, workspaceId: resolved.scope.workspaceId, classification: 'internal', destination: v7PluginOAuthDestination(providerId, pluginConnectionFlows.get(providerId)), remote: true, channel: 'dispatch', sourceKind: 'telemetry', sourceType: 'system', details: { version: 1, route: 'POST /api/v1/plugins/connections/:provider/begin', providerId, workspaceId: resolved.scope.workspaceId, bodySha256: v7SinkBodySha256(body) }, });
        if (!gate.allowed) return v7SinkBlocked(c, gate);
      }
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
      if (v7BoundaryFacadeOn) {
        let callbackAuth = c.get('authContext') ?? null;
        if (!callbackAuth && indexed?.sessionId) {
          callbackAuth = { kind: 'session', principal: { userId: activeUserKey }, session: { id: indexed.sessionId } };
        }
        const gate = await v7SinkGate(c, { kind: 'plugin_connection_callback', operationKey: `plugin-connection:callback:${providerId}:${createHash('sha256').update(String(c.req.query('state') ?? '')).digest('hex')}`, workspaceId: entry.workspaceId ?? indexed?.entry?.workspaceId ?? null, authContext: callbackAuth, classification: 'internal', destination: v7PluginOAuthDestination(providerId, pluginConnectionFlows.get(providerId)), remote: true, channel: 'dispatch', sourceKind: 'telemetry', sourceType: 'system', details: { version: 1, route: 'GET /api/v1/plugins/connections/:provider/callback', providerId, stateSha256: createHash('sha256').update(String(c.req.query('state') ?? '')).digest('hex'), codeSha256: createHash('sha256').update(String(c.req.query('code') ?? '')).digest('hex') }, });
        if (!gate.allowed) {
          if (!wantsHtml) return v7SinkBlocked(c, gate);
          return pluginConnectionReply(c, pluginConnectionFailure('execution_boundary_denied', `the execution boundary blocked this connection callback (${gate.code})`), true);
        }
      }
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
      if (v7BoundaryFacadeOn) {
        const gate = await v7SinkGate(c, { kind: 'plugin_connection_disconnect', operationKey: `plugin-connection:disconnect:${connectionId}`, workspaceId: resolved.scope.workspaceId, classification: 'confidential', destination: { id: 'local:plugin', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/plugins/connections/:connectionId/disconnect', connectionId, providerId: found.entry.providerId ?? null, workspaceId: resolved.scope.workspaceId }, });
        if (!gate.allowed) return v7SinkBlocked(c, gate);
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
      if (v7BoundaryFacadeOn) {
        const gate = await v7SinkGate(c, { kind: 'plugin_connection_default', operationKey: `plugin-connection:default:${connectionId}`, workspaceId: resolved.scope.workspaceId, classification: 'internal', destination: { id: 'local:plugin', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/plugins/connections/:connectionId/default', connectionId, providerId: found.entry.providerId ?? null, workspaceId: resolved.scope.workspaceId }, });
        if (!gate.allowed) return v7SinkBlocked(c, gate);
      }
      const outcome = await found.entry.lifecycle.setDefaultConnection({ connectionId, ...resolved.scope });
      if (!outcome.ok) return pluginConnectionOutcomeError(c, outcome);
      pluginConnectionPersist();
      return pluginJson(c, outcome);
    } catch {
      return pluginJsonError(c, 500, 'connection_default_failed', 'the default plugin connection could not be changed');
    }
  });
  const updateSigning = createUpdateSigningGate(updateSigningTrust); const updateSigningDenied = (c, r, kind, extra = {}) => { if (r.status && r.status !== 200) return updateNoStoreError(c, r.code, r.message, r.status); const integrity = kind === 'apply' && r.integrity === true; return pluginJson(c, { ok: false, code: integrity ? 'candidate_integrity_failed' : r.code, message: r.message, ...(integrity ? { cause: r.code } : {}), ...(kind === 'preview' ? { consent: null, autoInstall: false, blockers: [{ gate: 'candidate', code: r.code, message: r.message }] } : { autoInstall: false }), ...extra }); };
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
    if (!selectedSource.ok) return updateNoStoreError(c, selectedSource.code, selectedSource.error, selectedSource.status); const updateSigningResult = updateSigning.verifySource({ root, source: selectedSource.source }); if (!updateSigningResult.ok) return updateSigningDenied(c, updateSigningResult, 'check', { available: false, activeTasks: activePromptTaskCount() });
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
    const activeTasks = activePromptTaskCount(); const updateSigningResult = updateSigning.verifyPreview({ root, candidateId }); if (!updateSigningResult.ok) return updateSigningDenied(c, updateSigningResult, 'preview', { activeTasks, candidateId: candidateId ?? null });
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
    if (v7BoundaryFacadeOn) { const bodySha256 = v7SinkBodySha256(parsed.body ?? {}); const gate = await v7SinkGate(c, { kind: 'app_update_apply', operationKey: `app-update-apply:${candidateId ?? 'auto'}:${bodySha256.slice(0, 24)}`, classification: 'internal', destination: { id: 'local:runtime', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/updates/apply', candidateId: candidateId ?? null, bodySha256 } }); if (!gate.allowed) return v7SinkBlocked(c, gate); } const updateSigningResult = updateSigning.verifyApply({ root, candidateId }); if (!updateSigningResult.ok) return updateSigningDenied(c, updateSigningResult, 'apply', { candidateId: candidateId ?? null });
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
    if (v7BoundaryFacadeOn) { const bodySha256 = v7SinkBodySha256(parsed.body ?? {}); const gate = await v7SinkGate(c, { kind: 'app_update_rollback', operationKey: `app-update-rollback:${backupId ?? 'latest'}:${bodySha256.slice(0, 24)}`, classification: 'internal', destination: { id: 'local:runtime', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/updates/rollback', backupId: backupId ?? null, confirm: confirm === true, bodySha256 } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
    if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'app_update_channel', operationKey: `app-update-channel:${channel}`, classification: 'internal', destination: { id: 'local:runtime', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/updates/channel', channel } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    try {
      return pluginJson(c, setUpdateEngineChannel({ root, channel }));
    } catch { return updateNoStoreError(c, 'update_failed', 'the update channel could not be changed'); }
  });
  // --- V3.0 plugin registry and versioned artifacts ---------------------------
  const v7PluginSink = (c, kind, operationKey, details) => v7SinkGate(c, { kind, operationKey, classification: 'confidential', destination: { id: 'local:plugin', locality: 'local' }, details: { version: 1, ...details } });
  app.get('/api/v1/plugins', (c) => c.json({ plugins: plugins.list() }));
  app.post('/api/v1/plugins/install', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (v7BoundaryFacadeOn) { const bodySha256 = v7SinkBodySha256(body); const gate = await v7PluginSink(c, 'plugin_install', `plugin-install:${bodySha256.slice(0, 24)}`, { route: 'POST /api/v1/plugins/install', bodySha256 }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.install(body.manifest ?? body, { source: body.source ?? 'local' });
      stampPluginEvents(c, before);
      return c.json(result, 201);
    } catch (error) { return productError(c, error); }
  });
  registerV7PluginHealthRoute(app, { isInstanceOwner: authIsInstanceOwner, resolveScope: pluginConnectionScope, connections: pluginConnectionRegistry, providerStatus: pluginConnectionProviderStatus, pluginRows: plugins, healthCache: pluginHealthCache, receipts: pluginHealthReceipts, now: v7NowFn }); // V7.1 P1-06 SW-521 owner-only read-only health; must precede :id
  app.get('/api/v1/plugins/:id', (c) => { const p = plugins.get(c.req.param('id')); return p ? c.json(p) : c.json({ error: 'plugin not found' }, 404); });
  app.patch('/api/v1/plugins/:id/config', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (v7BoundaryFacadeOn) { const pluginId = c.req.param('id'); const bodySha256 = v7SinkBodySha256(body); const gate = await v7PluginSink(c, 'plugin_config', `plugin-config:${pluginId}:${bodySha256.slice(0, 24)}`, { route: 'PATCH /api/v1/plugins/:id/config', pluginId, bodySha256 }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.configure(c.req.param('id'), body.config ?? body);
      stampPluginEvents(c, before);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/plugins/:id/enable', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (v7BoundaryFacadeOn) { const pluginId = c.req.param('id'); const gate = await v7PluginSink(c, 'plugin_enable', `plugin-enable:${pluginId}`, { route: 'POST /api/v1/plugins/:id/enable', pluginId, acknowledgePermissions: body.acknowledgePermissions === true }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.enable(c.req.param('id'), { acknowledgePermissions: body.acknowledgePermissions === true });
      stampPluginEvents(c, before);
      return c.json(result);
    }
    catch (error) { return c.json({ error: error.message, code: 'plugin/permission-ack-required' }, /acknowledgement/.test(error.message) ? 409 : 400); }
  });
  app.post('/api/v1/plugins/:id/disable', async (c) => {
    if (v7BoundaryFacadeOn) { const pluginId = c.req.param('id'); const gate = await v7PluginSink(c, 'plugin_disable', `plugin-disable:${pluginId}`, { route: 'POST /api/v1/plugins/:id/disable', pluginId }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.disable(c.req.param('id'));
      stampPluginEvents(c, before);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/plugins/:id/suspend', async (c) => {
    if (v7BoundaryFacadeOn) { const pluginId = c.req.param('id'); const gate = await v7PluginSink(c, 'plugin_suspend', `plugin-suspend:${pluginId}`, { route: 'POST /api/v1/plugins/:id/suspend', pluginId }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.suspend(c.req.param('id'));
      stampPluginEvents(c, before);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/plugins/:id/update', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (v7BoundaryFacadeOn) { const pluginId = c.req.param('id'); const bodySha256 = v7SinkBodySha256(body); const gate = await v7PluginSink(c, 'plugin_update', `plugin-update:${pluginId}:${bodySha256.slice(0, 24)}`, { route: 'POST /api/v1/plugins/:id/update', pluginId, bodySha256 }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    try {
      const before = eventRowIdCeiling('plugin_events');
      const result = plugins.update(c.req.param('id'), body.manifest ?? body);
      stampPluginEvents(c, before);
      return c.json(result);
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/plugins/:id/rollback', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (v7BoundaryFacadeOn) { const pluginId = c.req.param('id'); const bodySha256 = v7SinkBodySha256(body); const gate = await v7PluginSink(c, 'plugin_rollback', `plugin-rollback:${pluginId}:${bodySha256.slice(0, 24)}`, { route: 'POST /api/v1/plugins/:id/rollback', pluginId, bodySha256 }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
  app.delete('/api/v1/plugins/:id', async (c) => {
    if (v7BoundaryFacadeOn) { const pluginId = c.req.param('id'); const gate = await v7PluginSink(c, 'plugin_remove', `plugin-remove:${pluginId}`, { route: 'DELETE /api/v1/plugins/:id', pluginId }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    try { return c.json(plugins.remove(c.req.param('id'))); } catch (error) { return productError(c, error); }
  });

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
  app.post('/api/v1/permissions/grants', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (v7BoundaryFacadeOn) {
      const projectId = typeof body?.projectId === 'string' && body.projectId ? body.projectId : null;
      const gate = await v7SinkGate(c, { kind: 'permission_grant_create', operationKey: `grant:${projectId ?? ''}:${v7SinkBodySha256({ projectId, scopeType: body?.scopeType ?? null, scopeId: body?.scopeId ?? null, ttlSeconds: body?.ttlSeconds ?? null })}`, projectId, classification: 'internal', details: { version: 1, route: 'POST /api/v1/permissions/grants', projectId, scopeType: body?.scopeType ?? null, ttlSeconds: body?.ttlSeconds ?? null }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
    try { return c.json(permissions.createGrant({ ...body, userId: bootstrap.owner.id, mode: 'full_admin' }), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/permissions/grants/:id/revoke', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (v7BoundaryFacadeOn) {
      const existing = permissions.getGrant(c.req.param('id'));
      if (existing) {
        const gate = await v7SinkGate(c, { kind: 'permission_grant_revoke', operationKey: `grant-revoke:${existing.id}`, projectId: existing.projectId ?? null, classification: 'internal', details: { version: 1, route: 'POST /api/v1/permissions/grants/:id/revoke', grantId: existing.id, projectId: existing.projectId ?? null, reasonSha256: v7SinkBodySha256(body?.reason ?? '') }, }); // W374-F2: audited, never blocks this safety-reducing revoke
      }
    }
    try { const revoked = permissions.revokeGrant(c.req.param('id'), { reason: body.reason ?? 'owner revoked', userId: bootstrap.owner.id }); const abortedRuns = abortPermissionRuns(revoked.id); return c.json({ ...revoked, abortedRuns }); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/permissions/revoke-all', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (v7BoundaryFacadeOn) {
      const projectId = typeof body?.projectId === 'string' && body.projectId ? body.projectId : null;
      const gate = await v7SinkGate(c, { kind: 'permission_revoke_all', operationKey: `revoke-all:${projectId ?? 'account'}`, projectId, classification: 'internal', details: { version: 1, route: 'POST /api/v1/permissions/revoke-all', projectId, reasonSha256: v7SinkBodySha256(body?.reason ?? '') }, }); // W374-F2: audited, never blocks this safety-reducing revoke-all
    }
    try { const active = permissions.listGrants({ projectId: body.projectId ?? null, userId: bootstrap.owner.id }); const result = permissions.revokeAll({ projectId: body.projectId ?? null, userId: bootstrap.owner.id, reason: body.reason ?? 'owner emergency stop' }); let abortedRuns = 0; for (const grant of active) abortedRuns += abortPermissionRuns(grant.id); return c.json({ ...result, abortedRuns }); } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/permissions/audit', (c) => { try { const projectId = c.req.query('projectId') ?? null; const limit = Number(c.req.query('limit') ?? 100); if (c.get('authContext') && projectId) return c.json({ events: permissionEventsForRequest(c, { projectId, limit }) }); return c.json({ events: permissions.events({ projectId, userId: c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id, limit }) }); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/permission-proposals', (c) => { try { const projectId = c.req.query('projectId') ?? null; if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404); return c.json({ proposals: permissions.listProposals({ projectId, userId: c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id, state: c.req.query('state') ?? 'pending' }), manualApproval: 'Approve once permits one state-changing run; reject cancels it. No automatic approval and no paid fallback.' }); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/permission-proposals/:id', (c) => { try { const p = permissions.getProposal(c.req.param('id')); const selfId = c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id; if (!p || p.userId !== selfId) return c.json({ error: 'permission proposal not found' }, 404); return c.json(p); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/permission-proposals/:id/decide', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (v7BoundaryFacadeOn) {
      const existing = permissions.getProposal(c.req.param('id'));
      const selfId = c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id;
      if (existing && existing.userId === selfId) {
        const requestedDecision = ['approve_once', 'approved'].includes(body.decision) ? 'approved'
          : (['reject', 'rejected'].includes(body.decision) ? 'rejected' : String(body.decision ?? 'reject'));
        const gate = await v7SinkGate(c, { kind: 'permission_proposal_decide', operationKey: `proposal:${existing.id}:${requestedDecision}`, projectId: existing.projectId ?? null, classification: 'internal', details: { version: 1, route: 'POST /api/v1/permission-proposals/:id/decide', proposalId: existing.id, projectId: existing.projectId ?? null, promptId: existing.promptId ?? null, decision: requestedDecision, noteSha256: v7SinkBodySha256(body.note ?? '') }, });
        // W374-F2: a gate denial blocks only the approve/execute direction; reject (including the default) is safety-reducing.
        if (!gate.allowed && proposalDecisionRequiresSinkGate(body.decision)) return v7SinkBlocked(c, gate);
      }
    }
    try { const proposal = permissions.decideProposal(c.req.param('id'), { userId: c.get('authContext') ? ownerIdForRequest(c) : bootstrap.owner.id, decision: body.decision ?? 'reject', note: body.note ?? null }); const prompt = proposal.promptId ? db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(proposal.promptId) : null; let promptStatus = prompt?.status ?? null; if (prompt) { if (proposal.state === 'approved' && prompt.status === 'waiting') { db.prepare("UPDATE prompt_runs SET status='queued', updated_at=? WHERE id=?").run(new Date().toISOString(), prompt.id); promptStatus = 'queued'; pushStep(prompt.id, 'Manual proposal approved once', `proposal ${proposal.id} · one-shot owner approval; policy gates still apply`); scheduler.kick(); } else if (proposal.state === 'rejected' && ['waiting','queued'].includes(prompt.status)) { db.prepare("UPDATE prompt_runs SET status='cancelled', completed_at=?, updated_at=? WHERE id=?").run(new Date().toISOString(), new Date().toISOString(), prompt.id); promptStatus = 'cancelled'; pushStep(prompt.id, 'Manual proposal rejected', `proposal ${proposal.id} · ${body.note ?? 'owner rejected'}`); } } return c.json({ proposal, promptId: proposal.promptId ?? null, promptStatus }); } catch (error) { return productError(c, error); } });

  // --- V6.0 Game Studio foundation -------------------------------------------
  // APPJS-EXTRACTION-2: the 39 game-studio routes moved verbatim to gameStudioRoutes.js;
  // this call stays at the original sequence point so Hono order is unchanged.
  registerGameStudioRoutes(app, {
    gameStudio, gameBuilds, db, authzAccessibleIds, authIsInstanceOwner, bootstrap, productError,
  });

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
    const body = await c.req.json().catch(() => ({})); if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'model_evolution_review_create', operationKey: `model-evolution-review-create:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'internal', destination: { id: 'local:model-evolution', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/model-evolution/reviews', bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    try {
      // Auth session: ignore any body createdBy; attribute the review to the
      // verified principal (instance owner keeps the legacy 'owner' sentinel).
      const input = c.get('authContext') ? { ...body, createdBy: sessionActorForRequest(c) } : body;
      return c.json(modelEvolution.createReview(input), 201);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/model-evolution/reviews/:id', (c) => { const r = modelEvolution.getReview(c.req.param('id')); return r ? c.json(r) : c.json({ error: 'model evolution review not found' }, 404); });
  app.post('/api/v1/model-evolution/reviews/:id/measurements', async (c) => {
    const body = await c.req.json().catch(() => ({})); if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'model_evolution_measurement_record', operationKey: `model-evolution-measurement:${c.req.param('id')}:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'internal', destination: { id: 'local:model-evolution', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/model-evolution/reviews/:id/measurements', reviewId: c.req.param('id'), bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
    try { return c.json(modelEvolution.recordMeasurement(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/model-evolution/reviews/:id/evaluate', async (c) => { if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'model_evolution_evaluate', operationKey: `model-evolution-evaluate:${c.req.param('id')}`, classification: 'internal', destination: { id: 'local:model-evolution', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/model-evolution/reviews/:id/evaluate', reviewId: c.req.param('id') } }); if (!gate.allowed) return v7SinkBlocked(c, gate); } try { return c.json(modelEvolution.evaluate(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/model-evolution/reviews/:id/promote', async (c) => {
    const body = await c.req.json().catch(() => ({})); if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'model_evolution_promote', operationKey: `model-evolution-promote:${c.req.param('id')}`, classification: 'internal', destination: { id: 'local:model-evolution', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/model-evolution/reviews/:id/promote', reviewId: c.req.param('id'), bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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
    const body = await c.req.json().catch(() => ({})); if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'model_evolution_rollback', operationKey: `model-evolution-rollback:${c.req.param('category')}:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'internal', destination: { id: 'local:model-evolution', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/model-evolution/champions/:category/rollback', taskCategory: c.req.param('category'), bodySha256: v7SinkBodySha256(body) } }); if (!gate.allowed) return v7SinkBlocked(c, gate); }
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

  // --- V6.3 Diagnose Vanthor — read-only runtime diagnostics --------------------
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
    'outbox/invalid-executor': 400, 'outbox/corrupt-gate': 500, 'outbox/internal-error': 500, 'outbox/storage-full': 507,
  });
  const outboxNoStore = (c, payload, status = 200) => {
    c.header('cache-control', 'no-store');
    return c.json(payload, status);
  };
  const outboxRoute = (handler) => async (c) => {
    try { return await handler(c); }
    catch (error) {
      if (!(error instanceof OutboxError)) throw error;
      const storageFull = error.code === 'outbox/storage-full';
      const status = OUTBOX_HTTP_STATUS[error.code] ?? (String(error.code).startsWith('outbox/') ? 400 : 500);
      // Details from the library carry only JSON paths / ids — never payload text.
      const details = error.details && typeof error.details === 'object' && !Array.isArray(error.details) ? error.details : null;
      return outboxNoStore(c, storageFull ? outboxStorageFullHttpBody(error) : {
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
    const result = await service.enqueueWithDiskPressureRetry({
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
    if (v7BoundaryFacadeOn) {
      const gate = await v7SinkGate(c, { kind: 'capture_finder_preview', operationKey: `capture:finder-preview:${workspaceId}:${v7SinkBodySha256(body)}`, workspaceId, authContext: ctx, classification: 'confidential', destination: { id: 'local:capture', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/capture/finder/preview', workspaceId, action: body.action ?? null, bodySha256: v7SinkBodySha256(body) }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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
    if (v7BoundaryFacadeOn) {
      const gate = await v7SinkGate(c, { kind: 'capture_screenshot_preview', operationKey: `capture:screenshot-preview:${workspaceId}:${v7SinkBodySha256(body)}`, workspaceId, authContext: ctx, classification: 'confidential', destination: { id: 'local:capture', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/capture/screenshots/preview', workspaceId, action: body.action ?? null, bodySha256: v7SinkBodySha256(body) }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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
  app.post('/api/v1/capture/previews/:id/permission/request', withCaptureAuth(async (c, ctx) => {
    const id = c.req.param('id');
    if (!captureOwnedSnapshot(ctx, id, 'write')) return capturePreviewNotFound(c);
    if (v7BoundaryFacadeOn) {
      const gate = await v7SinkGate(c, { kind: 'capture_permission_request', operationKey: `capture:permission-request:${id}`, workspaceId: captureOwnedSnapshot(ctx, id, 'write')?.workspaceId ?? null, authContext: ctx, classification: 'confidential', destination: { id: 'local:capture', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/capture/previews/:id/permission/request', previewId: id }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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
    if (v7BoundaryFacadeOn) {
      const gate = await v7SinkGate(c, { kind: 'capture_permission_resolve', operationKey: `capture:permission-resolve:${id}`, workspaceId: captureOwnedSnapshot(ctx, id, 'write')?.workspaceId ?? null, authContext: ctx, classification: 'confidential', destination: { id: 'local:capture', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/capture/previews/:id/permission/resolve', previewId: id, granted: parsed.body.granted }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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
    if (v7BoundaryFacadeOn) {
      const gate = await v7SinkGate(c, { kind: 'capture_consent', operationKey: `capture:consent:${id}`, workspaceId: captureOwnedSnapshot(ctx, id, 'write')?.workspaceId ?? null, authContext: ctx, classification: 'confidential', destination: { id: 'local:capture', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/capture/previews/:id/consent', previewId: id, digestSha256: v7SinkBodySha256(String(body.digest ?? '')), confirm: body.confirm === true }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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
      if (v7BoundaryFacadeOn) {
        const gate = await v7SinkGate(c, { kind: `capture_${action}`, operationKey: `capture:${action}:${id}`, workspaceId: captureOwnedSnapshot(ctx, id, 'write')?.workspaceId ?? null, authContext: ctx, classification: 'confidential', destination: { id: 'local:capture', locality: 'local' }, details: { version: 1, route: `POST /api/v1/capture/previews/:id/${action}`, previewId: id, action, reasonSha256: v7SinkBodySha256(String(details.reason ?? '')) }, });
        if (!gate.allowed) return v7SinkBlocked(c, gate);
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
    if (v7BoundaryFacadeOn) {
      const gate = await v7SinkGate(c, { kind: 'capture_opt_in', operationKey: 'capture:opt-in', authContext: ctx, classification: 'internal', destination: { id: 'local:capture', locality: 'local' }, details: { version: 1, route: 'PUT /api/v1/capture/opt-in', finder: parsed.body.finder === true, screenshots: parsed.body.screenshots === true, bodySha256: v7SinkBodySha256(parsed.body) }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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
    if (v7BoundaryFacadeOn) {
      const gate = await v7SinkGate(c, { kind: 'capture_revoke_all', operationKey: 'capture:revoke-all', authContext: ctx, classification: 'internal', destination: { id: 'local:capture', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/capture/revoke-all', reasonSha256: v7SinkBodySha256(String(parsed.body.reason ?? '')) }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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
    if (v7BoundaryFacadeOn) {
      const body = parsed.body ?? {};
      const gate = await v7SinkGate(c, { kind: 'repair_apply', operationKey: `repair-apply:${typeof body.planFingerprint === 'string' ? body.planFingerprint : v7SinkBodySha256(body)}`, classification: 'internal', destination: { id: 'local:repair', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/repairs/apply', planFingerprint: typeof body.planFingerprint === 'string' ? body.planFingerprint.slice(0, 128) : null, confirm: body.confirm === true, bodySha256: v7SinkBodySha256(body), }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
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

  // --- V5.0 Operational Trust — Diagnose Vanthor --------------------------------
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
    if (v7BoundaryFacadeOn) {
      const planId = c.req.param('planId');
      let projectId = null;
      try { projectId = db.prepare('SELECT project_id FROM audit_events WHERE id = ?').get(planId)?.project_id ?? null; } catch { /* the gate falls back to the owner workspace */ }
      const gate = await v7SinkGate(c, { kind: 'health_repair_apply', operationKey: `health-repair-apply:${planId}`, projectId, classification: 'internal', destination: { id: 'local:repair', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/health/repairs/:planId/apply', planId, confirm: body?.confirm === true, bodySha256: v7SinkBodySha256(body ?? {}) } });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
    try { return c.json(await health.applyRepair(c.req.param('planId'), { confirm: body?.confirm === true, actor: bootstrap.owner.id, reason: body?.reason ?? null })); } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/health/repairs/:planId/rollback', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (v7BoundaryFacadeOn) {
      const planId = c.req.param('planId');
      let projectId = null;
      try { projectId = db.prepare('SELECT project_id FROM audit_events WHERE id = ?').get(planId)?.project_id ?? null; } catch { /* the gate falls back to the owner workspace */ }
      const gate = await v7SinkGate(c, { kind: 'health_repair_rollback', operationKey: `health-repair-rollback:${planId}`, projectId, classification: 'internal', destination: { id: 'local:repair', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/health/repairs/:planId/rollback', planId, confirm: body?.confirm === true, bodySha256: v7SinkBodySha256(body ?? {}) } });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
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

  // --- V5.0 Vanthor Design Studio ------------------------------------------------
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
  // APPJS-EXTRACTION-3: the 23 preview routes + previewRouteOwnerOnly moved verbatim
  // to previewRoutes.js; this call stays at the original sequence point so Hono
  // registration order and the owner-only route gate remain unchanged.
  registerPreviewRoutes(app, {
    previews, db, actionCenter, effectiveDataDir, productError,
    authRouteGateEnabled, authIsInstanceOwner, authGateDeny,
  });

  // --- V5.0 Multi-Device Compute Network ---------------------------------------
  const denyWorker = (c, nodeId) => computeNetwork.verifyNodeToken(nodeId, c.req.header('x-compute-worker-token') ?? null) ? null : c.json({ error: 'compute worker token is missing or invalid' }, 401);
  app.get('/api/v1/compute/nodes', (c) => c.json({ nodes: computeNetwork.listNodes({ ownerUserId: bootstrap.owner.id }) }));
  app.post('/api/v1/compute/nodes', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(computeNetwork.registerNode({ ...body, ownerUserId: bootstrap.owner.id }), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/compute/nodes/:id', (c) => { const n = computeNetwork.getNode(c.req.param('id')); return n && n.ownerUserId === bootstrap.owner.id ? c.json(n) : c.json({ error: 'compute node not found' }, 404); });
  app.post('/api/v1/compute/nodes/:id/token', async (c) => { const nodeId = c.req.param('id'); const n = computeNetwork.getNode(nodeId); if (!n || n.ownerUserId !== bootstrap.owner.id) return c.json({ error: 'compute node not found' }, 404); if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(c, { kind: 'compute_node_token_rotate', operationKey: `compute-node-token:${nodeId}`, classification: 'confidential', destination: { id: 'local:compute', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/compute/nodes/:id/token', nodeId } }); if (!gate.allowed) return v7SinkBlocked(c, gate); } try { return c.json(computeNetwork.rotateNodeToken(nodeId)); } catch (error) { return productError(c, error); } });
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
    id: '/',
    name: VANTHOR_IDENTITY.name,
    short_name: VANTHOR_IDENTITY.name,
    description: VANTHOR_IDENTITY.description,
    tagline: VANTHOR_IDENTITY.tagline,
    lang: 'en',
    dir: 'ltr',
    start_url: '/',
    display: 'standalone',
    background_color: VANTHOR_IDENTITY.colors.light,
    theme_color: VANTHOR_IDENTITY.colors.dark,
    icons: [
      { src: '/assets/vanthor/favicon/favicon-32.png', sizes: '32x32', type: 'image/png', purpose: 'any' },
      { src: '/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
      { src: '/assets/vanthor/app-icons/pwa/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/assets/vanthor/app-icons/pwa/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/assets/vanthor/app-icons/pwa/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/assets/vanthor/app-icons/pwa/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }));

  // VANTHOR canonical installable identity assets (brand/vanthor masters).
  // The map key is the only URL input; no request path ever reaches the fs.
  const serveVanthorAsset = (c, route) => {
    const asset = VANTHOR_ASSET_ROUTES[route];
    if (!asset) return c.json({ error: 'not found' }, 404);
    let bytes = null;
    try {
      const absolute = resolve(SOURCE_ROOT, asset.source);
      if (statSync(absolute).isFile()) bytes = readFileSync(absolute);
    } catch { /* approved master not generated yet — fall through to compat */ }
    if (!bytes && asset.compatRoute) bytes = branding.assets.get(asset.compatRoute)?.bytes ?? null;
    if (!bytes) return c.json({ error: 'not found' }, 404);
    return c.body(bytes, 200, { 'content-type': asset.contentType, 'cache-control': 'no-cache' });
  };
  // Legacy icon URLs are compatibility aliases to the VANTHOR artwork. They
  // are registered before the branding module's route loop: Hono matches the
  // first registered route, so old bookmarks/embeds never show pre-rename
  // icons. SVG logos and /icon.svg stay owned by the branding module.
  for (const [legacyRoute, canonicalRoute] of Object.entries(VANTHOR_COMPAT_ALIASES)) {
    app.get(legacyRoute, (c) => serveVanthorAsset(c, canonicalRoute));
  }
  for (const [route, asset] of branding.assets) {
    app.get(route, (c) => c.body(asset.bytes, 200, { 'content-type': asset.contentType, 'cache-control': 'no-cache' }));
  }
  for (const route of Object.keys(VANTHOR_ASSET_ROUTES)) {
    app.get(route, (c) => serveVanthorAsset(c, route));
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

  app.get('/sw.js', (c) => c.text(`// Vanthor service worker — offline fallback, NETWORK-FIRST.
// The shell must never serve a stale UI: pages always try the network first and
// fall back to cache only when offline. Bump CACHE on every shell change.
const CACHE = 'vanthor-shell-v7-brand';
const ASSETS = ${JSON.stringify(VANTHOR_SW_ASSETS)};
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => (k.startsWith('shall-shell-') || k.startsWith('vanthor-shell-')) && k !== CACHE).map((k) => caches.delete(k)))).then(() => clients.claim()));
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
      promptQueue.armRunNextWatcher(pending.id, pending.project_id);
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
        // V7.1 P0-12 qualification runner auto-tick is OPT-IN and DEFAULT OFF
        // (SHALL_V7_QUALIFICATION_TICK=1 / createApp v7QualificationTick). It
        // rides this existing schedule tick timer only — no new timer. Each
        // actively running/checkpoint_due plan gets one real-clock observation;
        // silence beyond policy.maxObservationGapMs becomes an observation_gap,
        // never active time. A plan is never auto-started or auto-resumed.
        if (v7QualificationTick === true) {
          try {
            const effectiveFlags = v7QualificationEffectiveFlags();
            if (effectiveFlags) {
              v7Qualification.tickActive({
                effectiveFlags, readiness: v7QualificationBackgroundReadiness(),
                buildId: typeof v7QualificationBuildId === 'string' && v7QualificationBuildId.trim()
                  ? v7QualificationBuildId.trim() : undefined,
              });
            }
          } catch { /* persistence/integrity failure stays fail-closed for the next tick */ }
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
  // V7.1 P0-10 G1 — owner-only read-only release provenance route (see releaseRoute.js).
  registerReleaseRoute(app, {
    now: () => new Date().toISOString(), runtimeRoot: SOURCE_ROOT, health: runtimeHealthIdentity,
    databaseReadiness: readDatabaseReadiness, readinessLatest: () => v7Readiness.latest(),
    runtimeVersion: SHALL_RUNTIME_VERSION, packageVersion: APP_PACKAGE_VERSION, runtimeBuildInfo, db, releaseEvidenceGateMode: v7ReleaseEvidenceGateMode,
  });
  return {
    app, db, identity, policy, approvals, devices, agentOrg, brand, bootstrap, scheduler, modelRelease, executor, workflow, knowledge, workspaceLifecycle,
    goals,
    schedules, scheduleTickTimer, scheduleExecutor,
    v7Runtime, v7Spending, v7WatchdogTimer, v7ContextBackup, v7Orchestration, v7RemoteRuntime, v7RemoteMobile, v7RoutingTeam, v7Lifecycle, v7Integration,
    v7LocalCIGateMode, v7LocalCIEvidenceStore, v7LocalCIGateProvider,
    v7MergeTrainProvider: v7MergeTrainProviderEffective, v7MergeTrainCiConfig: v7MergeTrainCiConfigResolved, v7MergeTrainCiConfigError,
    v7GlobalSwarmAdmissionMode, v7GlobalSwarmAdmission, v7GlobalSwarmAdmissionDeviceId,
    globalSwarmAdmission: v7GlobalSwarmAdmission,
    v7Egress,
    v7Policy,
    v7Boundary,
    v7StopControl, v7PromptSteer,
    v7Qualification,
    helpRuntime,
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
