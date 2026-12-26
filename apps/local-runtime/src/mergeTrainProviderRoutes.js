// W808 — app.js extraction for the merge-train provider setup + the new owner
// composed-candidate review route. app.js composes this module at the original
// registration point (run route → review route → status route); behaviour,
// body limits (shared v7MergeTrainReadBody), auth actor source and response
// errors are unchanged. The W805 run/status route literals stay in app.js so
// existing route-table extraction pins remain exact.

import {
  normalizeMergeTrainCiConfig, readMergeTrainCiConfigFile, createMergeTrainProviderRuntime,
} from './mergeTrainProviderRuntime.js';

const V7_MERGE_TRAIN_BODY_MAX_BYTES = 16 * 1024;

/** Shared strict 16 KiB merge-train body reader (app.js run route + review route). */
export const readMergeTrainBody = async (c) => {
  const declared = Number(c.req.header('content-length'));
  if (Number.isFinite(declared) && declared > V7_MERGE_TRAIN_BODY_MAX_BYTES) {
    return { error: true, status: 413, code: 'local_ci/body_too_large', message: 'the request body exceeds the merge-train limit' };
  }
  const raw = await c.req.text().catch(() => '');
  if (Buffer.byteLength(raw, 'utf8') > V7_MERGE_TRAIN_BODY_MAX_BYTES) {
    return { error: true, status: 413, code: 'local_ci/body_too_large', message: 'the request body exceeds the merge-train limit' };
  }
  if (!raw.trim()) return { error: true, status: 400, code: 'merge_train/invalid_body', message: 'a JSON object body is required' };
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { return { error: true, status: 400, code: 'merge_train/invalid_json', message: 'the request body is not valid JSON' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: true, status: 400, code: 'merge_train/invalid_body', message: 'a JSON object body is required' };
  }
  return { body: parsed };
};

/**
 * Resolve the effective merge-train provider for createApp:
 * explicit v7MergeTrainProvider (W805 test seam) wins; otherwise the real
 * provider is built from the trusted server-side CI suite config (option,
 * path option or SHALL_V7_MERGE_TRAIN_CI_CONFIG file). No config => provider
 * stays null (W805 fail-closed provider_unconfigured is preserved). An invalid
 * config creates no provider and returns only its error code.
 */
export function createMergeTrainProviderSetup({
  explicitProvider = null, ciConfig = null, ciConfigPath = null, env = process.env,
  evidenceStore = null, lifecycle = null, now = () => Date.now(), getIntegrationDoc = null,
} = {}) {
  if (explicitProvider !== null && explicitProvider !== undefined) {
    return { provider: explicitProvider, config: null, error: null };
  }
  let config = null;
  let error = null;
  try {
    if (ciConfig !== null && ciConfig !== undefined) {
      config = normalizeMergeTrainCiConfig(ciConfig);
    } else {
      const configPath = typeof ciConfigPath === 'string' && ciConfigPath.trim()
        ? ciConfigPath.trim()
        : (env && typeof env.SHALL_V7_MERGE_TRAIN_CI_CONFIG === 'string' && env.SHALL_V7_MERGE_TRAIN_CI_CONFIG.trim()
          ? env.SHALL_V7_MERGE_TRAIN_CI_CONFIG.trim() : null);
      if (configPath) config = readMergeTrainCiConfigFile(configPath);
    }
  } catch (caught) {
    config = null;
    error = typeof caught?.code === 'string' && caught.code ? caught.code : 'merge_train/ci_config_invalid';
  }
  let provider = null;
  if (config) {
    provider = createMergeTrainProviderRuntime({
      getIntegrationDoc, lifecycle, evidenceStore, ciConfig: config, now,
    });
  }
  return { provider, config, error };
}

/**
 * Register the W808 owner composed-candidate review authorization route. Same
 * central /api/v1/v7/local-ci/ owner-only auth branch; the actor comes from
 * actorFor(c) (the verified session principal), never from the request body.
 */
export function registerMergeTrainReviewRoute(app, { integration, actorFor, errorFor } = {}) {
  // W808 — owner explicit composed-candidate review authorization. The owner
  // reviews the exact currently queued change set (queueDigest + writer lease
  // + confirm:true) before the train may compose/merge it. The reviewer is the
  // verified session owner (never a request field); no reviewer/command/policy
  // override exists in the body.
  app.post('/api/v1/v7/local-ci/merge-train/review', async (c) => {
    const actor = actorFor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    const parsed = await readMergeTrainBody(c);
    if (parsed.error) return c.json({ error: parsed.message, code: parsed.code }, parsed.status);
    try { return c.json(integration.reviewMergeTrain(parsed.body, { actor })); }
    catch (error) { return errorFor(c, error); }
  });

  // W813 — owner-only governed composed-delivery evidence workflow. The owner
  // explicitly maps each predeclared lifecycle criterion (and its mandatory
  // negative control) to a command id in the trusted server-owned merge-train
  // CI config, bound to the exact queue/base/policy/review/candidates/TTL.
  // No request boolean, command, argv, policy, reviewer or verdict exists:
  // actual check results come only from the measured CI result of the exact
  // composed attempt. Registered here (same central owner-only /local-ci auth
  // branch + shared 16 KiB strict body reader) so app.js needs no change.
  app.post('/api/v1/v7/local-ci/merge-train/delivery-evidence', async (c) => {
    const actor = actorFor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    const parsed = await readMergeTrainBody(c);
    if (parsed.error) return c.json({ error: parsed.message, code: parsed.code }, parsed.status);
    try { return c.json(integration.submitDeliveryEvidence(parsed.body, { actor })); }
    catch (error) { return errorFor(c, error); }
  });
}

/**
 * W826 — owner-only read-only merge-train Mission Control view route.
 * Same central `/api/v1/v7/local-ci/` owner-only auth branch and verified
 * session actor as the status/review/delivery-evidence routes. Strict: GET
 * only (other methods are not registered → 404), no query parameters (400),
 * `cache-control: no-store`, no body, no writes, no network. The response is
 * `{ ok:true, schema:'shall.missionControl.mergeTrainView.v1', view }` where
 * `view` is the frozen W823 projection built by the runtime at the injected
 * server clock with safe server-derived pending-seal/branch/verdict inputs.
 */
export function registerMergeTrainMissionViewRoute(app, { integration, actorFor, errorFor } = {}) {
  app.get('/api/v1/v7/local-ci/merge-train/mission-view', (c) => {
    c.header('cache-control', 'no-store');
    const actor = actorFor(c);
    if (!actor) return c.json({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403);
    let url = null;
    try { url = new URL(c.req.url); } catch { url = null; }
    if (!url || url.search !== '') {
      return c.json({ error: 'this read-only route accepts no query parameters', code: 'merge_train/unknown_query' }, 400);
    }
    try { return c.json(integration.mergeTrainMissionView({ actor })); }
    catch (error) { return errorFor(c, error); }
  });
}
