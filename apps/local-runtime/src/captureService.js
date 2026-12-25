// V6.4 §9 U04 — host bridge between the pure capturePolicy state machine and
// the local runtime.
//
// The pure policy (packages/shall-product/src/capturePolicy.js) owns the
// preview -> permission -> consent -> dispatch state machine and its redacted
// audit events. This adapter adds the host-side checks it deliberately does
// not perform itself:
//
//   - real filesystem resolution: every Finder selection is lstat'ed and
//     realpath'ed; only regular files / directories whose real path is inside
//     one of the workspace's approved roots can be previewed. The canonical
//     path is what is previewed, so a retargeted symlink cannot redirect the
//     dispatch; every path is re-resolved again immediately before consent.
//   - approved workspace roots, never derived from a path in the request.
//   - workspace authorization: the host `authorize(payload)` hook is called by
//     the policy for `operation:'preview'` and again for `operation:'dispatch'`.
//   - screenshot origin allowlist and trusted screenshot metadata through the
//     optional `screenshotMeta` hook (called again before consent).
//   - destination boundary: the deepest existing ancestor of a relative
//     destination is realpath'ed and must stay inside the canonical root; a
//     symlinked destination that escapes the workspace is denied.
//   - an injectable audit sink that receives the policy's redacted events.
//
// It does NOT capture anything, read the clipboard, write files, send content
// or start a timer. Methods are synchronous by design and only do work when
// the host calls them after an explicit user action (`userInitiated: true`).
// A "dispatch" is a metadata/plan description only. No native executor is
// wired in this runtime: dispatch objects carry an `execution` marker
// ({executorWired:false, metadataOnly:true, executed:false}) and
// executeDispatch() fails closed with capture/executor-not-wired. Applying
// screenshot crop/redaction pixels remains a future native-executor job;
// complete()/fail() only record the manual state closure.
//
// This file adds no dependency to package.json: it imports node:fs plus the
// already-merged pure policy source directly (the package index stays
// untouched, like the other V6.4 additive services).

import { lstatSync, realpathSync } from 'node:fs';
import * as defaultPolicyModule from '../../../packages/shall-product/src/capturePolicy.js';

const {
  CapturePolicyError,
  CAPTURE_ACTION_CATALOG: DEFAULT_ACTION_CATALOG,
  CAPTURE_LIMITS: DEFAULT_LIMITS,
  CAPTURE_POLICY_VERSION: DEFAULT_POLICY_VERSION,
  CAPTURE_STATES: DEFAULT_STATES,
  normalizeAbsolutePath: defaultNormalizeAbsolutePath,
  isPathWithinRoot: defaultIsPathWithinRoot,
  normalizeOrigin: defaultNormalizeOrigin,
  normalizeDestination: defaultNormalizeDestination,
} = defaultPolicyModule;

export const CAPTURE_SERVICE_VERSION = 'shall-capture-service-v1';

// Explicit honesty marker attached to every dispatch metadata object. A
// dispatch is a consent-bound PLAN produced by the pure policy; it is never
// execution evidence. This runtime wires no native executor, so `executed`
// and `executorWired` are always false. executeDispatch() fails closed.
export const CAPTURE_DISPATCH_EXECUTION = Object.freeze({
  executorWired: false,
  metadataOnly: true,
  executed: false,
});

function withDispatchExecution(dispatch) {
  if (!dispatch || typeof dispatch !== 'object') return dispatch;
  return { ...dispatch, execution: { ...CAPTURE_DISPATCH_EXECUTION } };
}

// Service-level failures, all CapturePolicyError instances with a `.code`.
// The rest of the error vocabulary is the pure policy's own (`capture/*`).
export const CAPTURE_SERVICE_ERROR_CODES = Object.freeze([
  'capture/user-action-required',
  'capture/resource-unavailable',
  'capture/resource-kind-mismatch',
  'capture/resource-metadata-mismatch',
  'capture/destination-escape',
  'capture/metadata-unavailable',
]);

export const CAPTURE_SERVICE_METHODS = Object.freeze([
  'previewFinder', 'previewScreenshot', 'consent', 'getDispatch', 'executeDispatch', 'getPreview',
  'requestPermission', 'resolvePermission', 'cancel', 'deny', 'revoke',
  'revokeAll', 'complete', 'fail', 'list', 'audit', 'getOptIn', 'setOptIn',
  'pruneExpired', 'status',
]);

const OPTION_KEYS = Object.freeze([
  'policy', 'roots', 'origins', 'authorize', 'clock', 'screenshotMeta',
  'filesystem', 'auditSink', 'optIn', 'previewTtlMs', 'maxAuditEvents', 'idFactory',
]);

const POLICY_INSTANCE_METHODS = Object.freeze([
  'begin', 'consent', 'getPreview', 'listPreviews', 'listEvents',
  'requestPermission', 'resolvePermission', 'complete', 'fail', 'cancel',
  'deny', 'revoke', 'revokeAll', 'pruneExpired', 'getOptIn', 'setOptIn',
]);

const REQUEST_KEYS = Object.freeze({
  finder: Object.freeze(['kind', 'action', 'workspaceId', 'selection', 'destination', 'userInitiated']),
  screenshot: Object.freeze(['kind', 'action', 'workspaceId', 'image', 'origin', 'crop', 'redactions', 'permission', 'userInitiated']),
});

const isPlainObject = (value) => {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function fail(code, message, details) {
  throw new CapturePolicyError(code, message, details);
}

function assertAllowedKeys(object, allowed, label, code) {
  for (const key of Object.keys(object)) {
    if (allowed.includes(key)) continue;
    fail(code, `${label} has an unexpected field: ${String(key).replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 64)}`);
  }
}

function normalizeWorkspaceIdValue(value) {
  if (typeof value !== 'string') fail('capture/invalid-request', 'workspaceId must be a non-empty string');
  if (/[\u0000-\u001f\u007f]/.test(value)) fail('capture/invalid-request', 'workspaceId contains control characters');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200) fail('capture/invalid-request', 'workspaceId must be 1-200 characters');
  return trimmed;
}

/**
 * Create the host-side capture service.
 *
 * @param {object} [options]
 * @param {object} [options.policy] optional CapturePolicy instance, or a
 *        capturePolicy module namespace to construct the state machine from.
 *        When omitted this service constructs its own policy wired to the
 *        hooks below.
 * @param {Record<string,string[]>|Function} [options.roots] approved workspace
 *        root directories. Function form receives
 *        `{workspaceId, action, operation, kind}` and must be synchronous.
 * @param {string[]|Record<string,string[]>|Function} [options.origins]
 *        screenshot origin allowlist (exact http(s) origins or app:<bundle-id>).
 * @param {Function} [options.authorize] host authorization hook (fail-closed
 *        when absent). Called by the policy for preview and dispatch.
 * @param {Function} [options.clock] () => Date | epoch ms.
 * @param {Function} [options.screenshotMeta] trusted image metadata provider
 *        `(context) => {mimeType,width,height,byteLength?}`; called at preview
 *        and again immediately before consent.
 * @param {{realpath?:Function,lstat?:Function}} [options.filesystem]
 *        injectable realpath/lstat hooks (default: node:fs sync functions).
 * @param {Function|{write:Function}} [options.auditSink] receives redacted
 *        policy audit event copies, in order.
 * @param {object} [options.optIn] `{finder?:boolean,screenshots?:boolean}`
 *        initial opt-in (both families default OFF).
 */
export function createCaptureService(options = {}) {
  if (!isPlainObject(options)) fail('capture/invalid-options', 'createCaptureService options must be a plain object');
  assertAllowedKeys(options, OPTION_KEYS, 'createCaptureService options', 'capture/invalid-options');

  // -- injectable filesystem ------------------------------------------------
  const fsOption = options.filesystem ?? {};
  if (!isPlainObject(fsOption)) fail('capture/invalid-options', 'filesystem must be a plain object');
  assertAllowedKeys(fsOption, ['realpath', 'lstat'], 'filesystem', 'capture/invalid-options');
  const filesystem = {
    realpath: fsOption.realpath ?? realpathSync,
    lstat: fsOption.lstat ?? lstatSync,
  };
  if (typeof filesystem.realpath !== 'function' || typeof filesystem.lstat !== 'function') {
    fail('capture/invalid-options', 'filesystem.realpath and filesystem.lstat must be functions');
  }

  // -- providers -------------------------------------------------------------
  const rootsSource = options.roots ?? null;
  if (rootsSource !== null && typeof rootsSource !== 'function' && !isPlainObject(rootsSource)) {
    fail('capture/invalid-options', 'roots must be a workspaceId->string[] object or a function');
  }
  const originsSource = options.origins;
  if (originsSource !== undefined && typeof originsSource !== 'function'
    && !Array.isArray(originsSource) && !isPlainObject(originsSource)) {
    fail('capture/invalid-options', 'origins must be an array, an object, a function or omitted');
  }
  const authorize = options.authorize ?? null;
  if (authorize !== null && typeof authorize !== 'function') fail('capture/invalid-options', 'authorize must be a function or omitted');
  const clock = options.clock ?? (() => new Date());
  if (typeof clock !== 'function') fail('capture/invalid-options', 'clock must be a function');
  const screenshotMeta = options.screenshotMeta ?? null;
  if (screenshotMeta !== null && typeof screenshotMeta !== 'function') {
    fail('capture/invalid-options', 'screenshotMeta must be a function or omitted');
  }

  // -- audit sink -------------------------------------------------------------
  const auditSink = options.auditSink ?? null;
  let sinkWrite = null;
  if (auditSink !== null) {
    if (typeof auditSink === 'function') sinkWrite = (event) => auditSink(event);
    else if (typeof auditSink === 'object' && typeof auditSink.write === 'function') sinkWrite = (event) => auditSink.write(event);
    else fail('capture/invalid-options', 'auditSink must be a function or an object with a write(event) method');
  }

  // -- state machine (injectable) ----------------------------------------------
  let policyModule = defaultPolicyModule;
  let policy = null;
  if (options.policy !== undefined) {
    const injected = options.policy;
    if (injected && typeof injected.begin === 'function') policy = injected;
    else if (injected && typeof injected.CapturePolicy === 'function') policyModule = injected;
    else fail('capture/invalid-options', 'policy must be a CapturePolicy instance or the capturePolicy module');
  }
  if (policy) {
    for (const method of POLICY_INSTANCE_METHODS) {
      if (typeof policy[method] !== 'function') {
        fail('capture/invalid-options', `an injected capture policy is missing the ${method}() method`);
      }
    }
  }

  const actionCatalog = policyModule.CAPTURE_ACTION_CATALOG ?? DEFAULT_ACTION_CATALOG;
  const limits = policyModule.CAPTURE_LIMITS ?? DEFAULT_LIMITS;
  const states = policyModule.CAPTURE_STATES ?? DEFAULT_STATES;
  const policyVersion = policyModule.CAPTURE_POLICY_VERSION ?? DEFAULT_POLICY_VERSION;
  const normalizeAbsolutePath = policyModule.normalizeAbsolutePath ?? defaultNormalizeAbsolutePath;
  const isPathWithinRoot = policyModule.isPathWithinRoot ?? defaultIsPathWithinRoot;
  const normalizeOrigin = policyModule.normalizeOrigin ?? defaultNormalizeOrigin;
  const normalizeDestination = policyModule.normalizeDestination ?? defaultNormalizeDestination;

  // -- canonical workspace roots ----------------------------------------------
  // Both the lexical and the canonical form of each root are tracked so that a
  // symlinked root alias (for example /tmp -> /private/tmp on macOS) still
  // accepts paths a Finder selection reports, while the canonical path is the
  // boundary that is enforced and shown.
  function canonicalizeRoots(rawRoots) {
    let source = rawRoots;
    if (typeof source === 'string') source = [source];
    if (!Array.isArray(source) || source.length === 0) {
      fail('capture/roots-unavailable', 'no workspace roots are configured for this workspace');
    }
    if (source.length > 64) fail('capture/roots-unavailable', 'too many workspace roots');
    const canonical = [];
    const lexical = [];
    for (const raw of source) {
      if (typeof raw !== 'string') fail('capture/roots-unavailable', 'workspace roots must be absolute path strings');
      let lexicalPath;
      try { lexicalPath = normalizeAbsolutePath(raw, 'workspace root'); }
      catch { fail('capture/roots-unavailable', 'a workspace root is not a valid absolute path'); }
      if (lexicalPath === '/') fail('capture/roots-unavailable', 'the filesystem root cannot be a workspace boundary');
      let realPath;
      try { realPath = filesystem.realpath(lexicalPath); }
      catch { fail('capture/roots-unavailable', 'an approved workspace root is not available'); }
      if (typeof realPath !== 'string' || realPath.length === 0) {
        fail('capture/roots-unavailable', 'an approved workspace root has no real path');
      }
      try { realPath = normalizeAbsolutePath(realPath, 'workspace root'); }
      catch { fail('capture/roots-unavailable', 'an approved workspace root is not a valid absolute path'); }
      if (realPath === '/') fail('capture/roots-unavailable', 'the filesystem root cannot be a workspace boundary');
      let stat;
      try { stat = filesystem.lstat(realPath); }
      catch { fail('capture/roots-unavailable', 'an approved workspace root is not available'); }
      if (!stat || typeof stat.isDirectory !== 'function' || !stat.isDirectory()) {
        fail('capture/roots-unavailable', 'an approved workspace root is not a directory');
      }
      if (!canonical.includes(realPath)) canonical.push(realPath);
      if (!lexical.includes(lexicalPath)) lexical.push(lexicalPath);
    }
    return { canonical, lexical };
  }

  function resolveRoots(context) {
    let source = rootsSource;
    if (typeof source === 'function') {
      try { source = source({ ...context }); }
      catch { fail('capture/roots-unavailable', 'workspace root lookup failed'); }
    } else if (isPlainObject(source)) {
      source = source[context.workspaceId];
    }
    if (source === undefined || source === null) {
      fail('capture/roots-unavailable', 'no workspace roots are configured for this workspace');
    }
    return canonicalizeRoots(source);
  }

  function canonicalizeForPolicy(value) {
    const real = filesystem.realpath(value);
    if (typeof real !== 'string' || real.length === 0) {
      throw new CapturePolicyError('capture/path-escape', 'a selected resource has no real path');
    }
    return normalizeAbsolutePath(real, 'canonical path');
  }

  function allowedOriginsFor(context) {
    let source = originsSource;
    if (typeof source === 'function') {
      try { source = source({ ...context }); }
      catch { fail('capture/origin-not-allowed', 'allowed origin lookup failed'); }
    } else if (isPlainObject(source)) {
      source = source[context.workspaceId];
    }
    if (!Array.isArray(source)) {
      fail('capture/origin-not-allowed', 'no screenshot origins are allowed for this workspace');
    }
    return source.map((raw) => normalizeOrigin(raw));
  }

  // -- policy construction ----------------------------------------------------
  if (!policy) {
    const policyOptions = {
      workspaceRoots: (context) => resolveRoots(context).canonical,
      canonicalizePath: (value) => canonicalizeForPolicy(value),
      now: clock,
    };
    if (originsSource !== undefined) policyOptions.allowedOrigins = originsSource;
    if (authorize !== null) policyOptions.authorize = authorize;
    if (options.optIn !== undefined) policyOptions.optIn = options.optIn;
    if (options.previewTtlMs !== undefined) policyOptions.previewTtlMs = options.previewTtlMs;
    if (options.maxAuditEvents !== undefined) policyOptions.maxAuditEvents = options.maxAuditEvents;
    if (options.idFactory !== undefined) policyOptions.idFactory = options.idFactory;
    policy = new policyModule.CapturePolicy(policyOptions);
  } else if (options.optIn !== undefined) {
    policy.setOptIn(options.optIn);
  }

  // -- redacted audit sink delivery ---------------------------------------------
  // The policy owns the redacted in-memory event ring. The sink mirrors every
  // event in sequence order. Delivery uses a sequence watermark so an event is
  // never handed to a healthy sink twice; after a sink failure the watermark
  // stays put so the next explicit service call retries the missing tail.
  // Sink failures never change or block the policy decision.
  let auditWatermark = 0;
  let auditDelivered = 0;
  let auditFailures = 0;
  let auditLastErrorCode = null;
  let auditPumping = false;

  function sinkErrorCode(error) {
    if (error && typeof error.code === 'string' && error.code.length <= 64) return error.code;
    if (error && typeof error.name === 'string' && error.name.length <= 64) return error.name;
    return 'audit-sink-error';
  }

  function pumpAudit() {
    if (!sinkWrite || auditPumping) return 0;
    auditPumping = true;
    try {
      let events;
      try { events = policy.listEvents({ afterSeq: auditWatermark }); }
      catch { auditFailures += 1; auditLastErrorCode = 'audit-read-failed'; return 0; }
      let deliveredNow = 0;
      for (const event of events) {
        if (!event || !Number.isSafeInteger(event.seq) || event.seq <= auditWatermark) continue;
        try { sinkWrite(structuredClone(event)); }
        catch (error) {
          auditFailures += 1;
          auditLastErrorCode = sinkErrorCode(error);
          break;
        }
        auditWatermark = event.seq;
        auditDelivered += 1;
        deliveredNow += 1;
        auditLastErrorCode = null;
      }
      return deliveredNow;
    } finally {
      auditPumping = false;
    }
  }

  function decorate(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return snapshot;
    const out = {
      ...snapshot,
      // The dispatch id doubles as the consent handle for getDispatch().
      consentId: snapshot.dispatch && typeof snapshot.dispatch.dispatchId === 'string' ? snapshot.dispatch.dispatchId : null,
    };
    if (snapshot.dispatch) out.dispatch = withDispatchExecution(snapshot.dispatch);
    return out;
  }

  // -- finder validation --------------------------------------------------------
  function canonicalFinderSelection(rawSelection, canonicalRoots, lexicalRoots) {
    if (!Array.isArray(rawSelection) || rawSelection.length === 0) {
      fail('capture/invalid-selection', 'selection must be a non-empty array of selected resources');
    }
    if (rawSelection.length > limits.maxResources) {
      fail('capture/selection-too-large', `selection is limited to ${limits.maxResources} resources`);
    }
    const seen = new Set();
    const out = [];
    for (let index = 0; index < rawSelection.length; index += 1) {
      const raw = rawSelection[index];
      let item;
      if (typeof raw === 'string') {
        item = { path: raw };
      } else if (isPlainObject(raw)) {
        for (const key of Object.keys(raw)) {
          if (key !== 'path' && key !== 'kind' && key !== 'sizeBytes') {
            fail('capture/invalid-resource', `selection[${index}] has an unexpected field`);
          }
        }
        item = raw;
      } else {
        fail('capture/invalid-resource', `selection[${index}] must be a path string or a plain object`);
      }
      if (item.kind !== undefined && item.kind !== 'file' && item.kind !== 'folder') {
        fail('capture/resource-kind-not-allowed', `selection[${index}].kind must be file or folder`);
      }
      if (item.sizeBytes !== undefined
        && (!Number.isSafeInteger(item.sizeBytes) || item.sizeBytes < 0 || item.sizeBytes > limits.maxFileBytes)) {
        fail('capture/invalid-resource', `selection[${index}].sizeBytes is out of range`);
      }

      const lexicalPath = normalizeAbsolutePath(item.path, `selection[${index}].path`);
      if (lexicalPath === '/') fail('capture/path-outside-roots', 'selecting the filesystem root is not allowed');
      const lexicalAllowed = lexicalRoots.some((root) => isPathWithinRoot(lexicalPath, root));

      let canonicalPath;
      try { canonicalPath = filesystem.realpath(lexicalPath); }
      catch {
        if (lexicalAllowed) fail('capture/resource-unavailable', 'a selected resource is not available');
        fail('capture/path-outside-roots', 'a selected resource is outside the authorized workspace roots');
      }
      if (typeof canonicalPath !== 'string' || canonicalPath.length === 0) {
        fail('capture/resource-unavailable', 'a selected resource has no real path');
      }
      try { canonicalPath = normalizeAbsolutePath(canonicalPath, 'canonical path'); }
      catch { fail('capture/path-escape', 'a selected resource resolves to an invalid path'); }
      if (!canonicalRoots.some((root) => isPathWithinRoot(canonicalPath, root))) {
        if (lexicalAllowed) {
          fail('capture/path-escape', 'a selected resource escapes the workspace after resolving links');
        }
        fail('capture/path-outside-roots', 'a selected resource is outside the authorized workspace roots');
      }

      let stat;
      try { stat = filesystem.lstat(canonicalPath); }
      catch { fail('capture/resource-unavailable', 'a selected resource is not available'); }
      if (!stat || typeof stat.isFile !== 'function' || typeof stat.isDirectory !== 'function') {
        fail('capture/resource-unavailable', 'a selected resource could not be inspected');
      }
      const kind = stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : null;
      if (!kind) fail('capture/resource-kind-mismatch', 'selected resources must be regular files or folders');
      if (item.kind !== undefined && item.kind !== kind) {
        fail('capture/resource-kind-mismatch', 'the declared resource kind does not match the filesystem');
      }
      let sizeBytes;
      if (kind === 'file') {
        sizeBytes = Number(stat.size);
        if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
          fail('capture/resource-metadata-mismatch', 'the selected file does not have a valid size');
        }
        if (item.sizeBytes !== undefined && item.sizeBytes !== sizeBytes) {
          fail('capture/resource-metadata-mismatch', 'the declared resource size does not match the filesystem');
        }
      } else if (item.sizeBytes !== undefined) {
        fail('capture/resource-metadata-mismatch', 'a folder selection does not carry a file size');
      }
      if (seen.has(canonicalPath)) fail('capture/duplicate-resource', 'selection contains the same resource more than once');
      seen.add(canonicalPath);
      out.push(sizeBytes === undefined
        ? { path: canonicalPath, kind }
        : { path: canonicalPath, kind, sizeBytes });
    }
    out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return out;
  }

  // -- destination boundary ------------------------------------------------------
  // Relative destinations are validated lexically by the pure policy. The host
  // must additionally make sure no *existing* symlinked segment redirects the
  // target outside the canonical root. We walk from the destination up to the
  // first path that exists, realpath it, and require containment.
  function assertDestinationBoundary(canonicalRoot, relative) {
    const absolute = `${canonicalRoot === '/' ? '' : canonicalRoot}/${relative}`;
    let current = absolute;
    let existingStat = null;
    for (;;) {
      try { existingStat = filesystem.lstat(current); break; }
      catch (error) {
        if (error && error.code === 'ENOENT') {
          if (current === canonicalRoot) {
            fail('capture/destination-escape', 'the destination boundary could not be verified');
          }
          const parent = current.slice(0, current.lastIndexOf('/')) || '/';
          if (parent === current || !isPathWithinRoot(parent, canonicalRoot)) {
            fail('capture/destination-escape', 'the destination boundary could not be verified');
          }
          current = parent;
          continue;
        }
        fail('capture/destination-escape', 'the destination boundary could not be verified');
      }
    }
    let real;
    try { real = filesystem.realpath(current); }
    catch { fail('capture/destination-escape', 'the destination boundary could not be verified'); }
    if (typeof real !== 'string' || real.length === 0) {
      fail('capture/destination-escape', 'the destination boundary could not be verified');
    }
    try { real = normalizeAbsolutePath(real, 'destination boundary'); }
    catch { fail('capture/destination-escape', 'the destination boundary could not be verified'); }
    if (!isPathWithinRoot(real, canonicalRoot)) {
      fail('capture/destination-escape', 'the destination escapes the approved workspace root through a link');
    }
    if (current !== absolute) {
      // The deepest existing ancestor must be a directory (use its real stat,
      // because an in-root symlink to a directory is otherwise not isDirectory).
      let realStat;
      try { realStat = filesystem.lstat(real); }
      catch { fail('capture/destination-escape', 'the destination boundary could not be verified'); }
      if (!realStat || typeof realStat.isDirectory !== 'function' || !realStat.isDirectory()) {
        fail('capture/destination-escape', 'a destination parent is not a directory');
      }
    }
    return existingStat;
  }

  // -- screenshot metadata --------------------------------------------------------
  function callScreenshotMeta(context) {
    let result;
    try { result = screenshotMeta(context); }
    catch { fail('capture/metadata-unavailable', 'screenshot metadata could not be resolved'); }
    if (result && typeof result.then === 'function') {
      fail('capture/metadata-unavailable', 'screenshot metadata must be resolved synchronously');
    }
    if (!isPlainObject(result)) {
      fail('capture/metadata-unavailable', 'the screenshot metadata provider did not return image metadata');
    }
    return result;
  }

  function normalizeImageForComparison(image) {
    const mimeType = typeof image.mimeType === 'string' ? image.mimeType.trim().toLowerCase() : image.mimeType;
    return {
      mimeType,
      width: image.width,
      height: image.height,
      byteLength: image.byteLength === undefined ? null : image.byteLength,
    };
  }

  // -- explicit previews ------------------------------------------------------------
  function previewFinder(request) {
    try {
      if (!isPlainObject(request)) fail('capture/invalid-request', 'request must be a plain object');
      if (request.userInitiated !== true) {
        fail('capture/user-action-required', 'previewFinder requires an explicit user action (userInitiated: true)');
      }
      assertAllowedKeys(request, REQUEST_KEYS.finder, 'request', 'capture/invalid-request');
      if (request.kind !== undefined && request.kind !== 'finder') {
        fail('capture/kind-mismatch', 'previewFinder only accepts finder requests');
      }
      const { action } = request;
      if (typeof action !== 'string' || !hasOwn(actionCatalog, action)) fail('capture/unknown-action', 'unknown capture action');
      const descriptor = actionCatalog[action];
      if (descriptor.kind !== 'finder') fail('capture/kind-mismatch', `${action} is not a finder action`);
      const workspaceId = normalizeWorkspaceIdValue(request.workspaceId);

      if (typeof policy.getOptIn === 'function' && policy.getOptIn().finder !== true) {
        fail('capture/feature-disabled', 'finder actions are not enabled; the owner must opt in');
      }

      const resolved = resolveRoots({ workspaceId, action, operation: 'preview', kind: 'finder' });
      const selection = canonicalFinderSelection(request.selection, resolved.canonical, resolved.lexical);

      if (descriptor.requiresDestination) {
        if (request.destination === undefined) {
          fail('capture/destination-required', `${descriptor.label} requires an explicit relative workspace destination`);
        }
        if (typeof request.destination === 'string') {
          const relative = normalizeDestination(request.destination);
          assertDestinationBoundary(resolved.canonical[0], relative);
        }
      }

      const cleanRequest = { kind: 'finder', action, workspaceId, selection };
      if (request.destination !== undefined) cleanRequest.destination = request.destination;
      return decorate(policy.begin(cleanRequest));
    } finally {
      pumpAudit();
    }
  }

  function previewScreenshot(request) {
    try {
      if (!isPlainObject(request)) fail('capture/invalid-request', 'request must be a plain object');
      if (request.userInitiated !== true) {
        fail('capture/user-action-required', 'previewScreenshot requires an explicit user action (userInitiated: true)');
      }
      assertAllowedKeys(request, REQUEST_KEYS.screenshot, 'request', 'capture/invalid-request');
      if (request.kind !== undefined && request.kind !== 'screenshot') {
        fail('capture/kind-mismatch', 'previewScreenshot only accepts screenshot requests');
      }
      const { action } = request;
      if (typeof action !== 'string' || !hasOwn(actionCatalog, action)) fail('capture/unknown-action', 'unknown capture action');
      const descriptor = actionCatalog[action];
      if (descriptor.kind !== 'screenshot') fail('capture/kind-mismatch', `${action} is not a screenshot action`);
      const workspaceId = normalizeWorkspaceIdValue(request.workspaceId);

      if (typeof policy.getOptIn === 'function' && policy.getOptIn().screenshots !== true) {
        fail('capture/feature-disabled', 'screenshots actions are not enabled; the owner must opt in');
      }

      const origin = normalizeOrigin(request.origin);
      const allowed = allowedOriginsFor({ workspaceId, action, operation: 'preview', kind: 'screenshot' });
      if (!allowed.includes(origin)) {
        fail('capture/origin-not-allowed', 'the screenshot origin is not in the workspace allowlist');
      }

      let image = request.image;
      if (screenshotMeta !== null) {
        image = callScreenshotMeta({
          operation: 'preview', workspaceId, action, origin, image: request.image,
        });
      }

      const cleanRequest = { kind: 'screenshot', action, workspaceId, origin };
      if (image !== undefined) cleanRequest.image = image;
      if (request.crop !== undefined) cleanRequest.crop = request.crop;
      if (request.redactions !== undefined) cleanRequest.redactions = request.redactions;
      if (request.permission !== undefined) cleanRequest.permission = request.permission;
      return decorate(policy.begin(cleanRequest));
    } finally {
      pumpAudit();
    }
  }

  // -- live recheck immediately before consent ---------------------------------------
  // The pure policy rechecks roots, canonical paths, origins and the authorize
  // hook itself. The host adds the checks it alone can do: realpath/lstat still
  // resolve to the previewed canonical resource, destination ancestors still
  // stay in the root, and the trusted screenshot metadata has not changed.
  // Returns null when the preview is still valid, or a short reason code.
  function previewStillValid(snapshot) {
    if (snapshot.kind === 'finder') {
      let roots;
      try {
        roots = resolveRoots({
          workspaceId: snapshot.workspaceId, action: snapshot.action, operation: 'dispatch', kind: 'finder',
        }).canonical;
      } catch { return 'roots-unavailable'; }
      for (const resource of snapshot.resources) {
        if (resource.path === '/' || !roots.some((root) => isPathWithinRoot(resource.path, root))) {
          return 'path-outside-roots';
        }
        let real;
        try { real = filesystem.realpath(resource.path); }
        catch { return 'path-changed'; }
        if (typeof real !== 'string' || real.length === 0) return 'path-changed';
        try { real = normalizeAbsolutePath(real, 'canonical path'); }
        catch { return 'path-changed'; }
        if (real !== resource.path) return 'path-changed';
        if (!roots.some((root) => isPathWithinRoot(real, root))) return 'path-outside-roots';
        let stat;
        try { stat = filesystem.lstat(real); }
        catch { return 'path-changed'; }
        if (!stat || typeof stat.isDirectory !== 'function' || typeof stat.isFile !== 'function') return 'path-changed';
        const kind = stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : null;
        if (kind !== resource.kind) return 'path-changed';
        if (kind === 'file' && resource.sizeBytes !== null && Number(stat.size) !== resource.sizeBytes) {
          return 'path-changed';
        }
      }
      if (snapshot.destination) {
        if (snapshot.destination.root !== roots[0]) return 'destination-changed';
        try { assertDestinationBoundary(roots[0], snapshot.destination.relative); }
        catch { return 'destination-escape'; }
      }
      return null;
    }

    let origins;
    try {
      origins = allowedOriginsFor({
        workspaceId: snapshot.workspaceId, action: snapshot.action, operation: 'dispatch', kind: 'screenshot',
      });
    } catch { return 'origins-unavailable'; }
    if (!origins.includes(snapshot.screenshot.origin)) return 'origin-revoked';

    if (screenshotMeta !== null) {
      let fresh;
      try {
        fresh = callScreenshotMeta({
          operation: 'dispatch', previewId: snapshot.previewId,
          workspaceId: snapshot.workspaceId, action: snapshot.action,
          origin: snapshot.screenshot.origin, image: snapshot.screenshot.image,
        });
      } catch { return 'screenshot-meta-unavailable'; }
      const before = normalizeImageForComparison(snapshot.screenshot.image);
      const after = normalizeImageForComparison(fresh);
      if (before.mimeType !== after.mimeType || before.width !== after.width
        || before.height !== after.height || before.byteLength !== after.byteLength) {
        return 'screenshot-changed';
      }
    }
    return null;
  }

  // -- consent / dispatch ------------------------------------------------------------
  function consent(previewId, approval) {
    try {
      const snapshot = policy.getPreview(previewId);
      if (snapshot && snapshot.state === 'previewed' && isPlainObject(approval)
        && Object.keys(approval).every((key) => key === 'digest' || key === 'confirm')
        && approval.confirm === true
        && typeof approval.digest === 'string' && approval.digest.length === 64
        && approval.digest === snapshot.previewDigest
        && snapshot.permission.satisfied === true) {
        const reason = previewStillValid(snapshot);
        if (reason) {
          try { policy.revoke(previewId, { reason }); } catch { /* a concurrent state move is already fail-closed */ }
          throw new CapturePolicyError(
            'capture/authorization-revoked',
            'the preview is no longer valid for dispatch',
            { previewId, reason },
          );
        }
      }
      return decorate(policy.consent(previewId, approval));
    } finally {
      pumpAudit();
    }
  }

  // getDispatch accepts either the dispatch id (snapshot.consentId / dispatchId)
  // or the preview id. It returns the dispatch ONLY while the preview is still
  // in `consented` state: complete/fail/cancel/revoke/expire/opt-in withdrawal
  // all remove the dispatch and make this return null.
  function getDispatch(consentId) {
    try {
      if (typeof consentId !== 'string' || consentId.length === 0) return null;
      const byPreview = policy.getPreview(consentId);
      if (byPreview && byPreview.state === 'consented' && byPreview.dispatch) {
        return withDispatchExecution(structuredClone(byPreview.dispatch));
      }
      for (const snapshot of policy.listPreviews()) {
        if (snapshot.state === 'consented' && snapshot.dispatch
          && snapshot.dispatch.dispatchId === consentId) {
          return withDispatchExecution(structuredClone(snapshot.dispatch));
        }
      }
      return null;
    } finally {
      pumpAudit();
    }
  }

  // No native executor is wired in this runtime and no execute HTTP route is
  // registered. Any caller that tries to execute a consented dispatch plan
  // fails closed here: consent alone never claims completion and no pixels,
  // files or clipboard content are produced. A future native executor needs a
  // separately approved, explicitly enabled path instead of bypassing this.
  function executeDispatch(consentId) {
    throw new CapturePolicyError(
      'capture/executor-not-wired',
      'no capture executor is wired to this runtime; the consented dispatch is metadata only and nothing was executed',
      { consentId: typeof consentId === 'string' ? consentId : null },
    );
  }

  // -- ordinary state machine methods --------------------------------------------------
  function getPreview(previewId) {
    try {
      const snapshot = policy.getPreview(previewId);
      return snapshot ? decorate(snapshot) : null;
    } finally { pumpAudit(); }
  }

  function requestPermission(previewId) {
    try { return decorate(policy.requestPermission(previewId)); }
    finally { pumpAudit(); }
  }

  function resolvePermission(previewId, decision) {
    try { return decorate(policy.resolvePermission(previewId, decision)); }
    finally { pumpAudit(); }
  }

  function cancel(previewId, details = {}) {
    try { return decorate(policy.cancel(previewId, details)); }
    finally { pumpAudit(); }
  }

  function deny(previewId, details = {}) {
    try { return decorate(policy.deny(previewId, details)); }
    finally { pumpAudit(); }
  }

  function revoke(previewId, details = {}) {
    try { return decorate(policy.revoke(previewId, details)); }
    finally { pumpAudit(); }
  }

  function revokeAll(details = {}) {
    try { return policy.revokeAll(details); }
    finally { pumpAudit(); }
  }

  function complete(previewId) {
    try { return decorate(policy.complete(previewId)); }
    finally { pumpAudit(); }
  }

  // Named failDispatch so it does not shadow the module-level fail() error helper.
  function failDispatch(previewId, details = {}) {
    try { return decorate(policy.fail(previewId, details)); }
    finally { pumpAudit(); }
  }

  function pruneExpired() {
    try { return policy.pruneExpired(); }
    finally { pumpAudit(); }
  }

  function getOptIn() {
    return policy.getOptIn();
  }

  function setOptIn(patch) {
    try { return policy.setOptIn(patch); }
    finally { pumpAudit(); }
  }

  // list() is the preview list (policy.listPreviews) with an optional safe
  // filter. It deliberately returns snapshots only, never the raw policy.
  function list(filter = {}) {
    try {
      if (!isPlainObject(filter)) fail('capture/invalid-request', 'list filter must be a plain object');
      assertAllowedKeys(filter, ['workspaceId', 'kind', 'state'], 'list filter', 'capture/invalid-request');
      if (filter.workspaceId !== undefined && typeof filter.workspaceId !== 'string') {
        fail('capture/invalid-request', 'list filter workspaceId must be a string');
      }
      if (filter.kind !== undefined && filter.kind !== 'finder' && filter.kind !== 'screenshot') {
        fail('capture/invalid-request', 'list filter kind must be finder or screenshot');
      }
      if (filter.state !== undefined && !states.includes(filter.state)) {
        fail('capture/invalid-request', 'list filter state is not a capture state');
      }
      let snapshots = policy.listPreviews();
      if (filter.workspaceId !== undefined) snapshots = snapshots.filter((s) => s.workspaceId === filter.workspaceId);
      if (filter.kind !== undefined) snapshots = snapshots.filter((s) => s.kind === filter.kind);
      if (filter.state !== undefined) snapshots = snapshots.filter((s) => s.state === filter.state);
      return snapshots.map(decorate);
    } finally { pumpAudit(); }
  }

  // audit() returns the policy's redacted event ring (defensive copies). The
  // sink receives exactly these events in sequence order.
  function audit(filter = {}) {
    return policy.listEvents(filter);
  }

  // status() is the host-facing diagnostics surface (no secrets, no paths).
  function status() {
    try {
      const snapshots = policy.listPreviews();
      const byState = {};
      for (const snapshot of snapshots) byState[snapshot.state] = (byState[snapshot.state] ?? 0) + 1;
      return {
        schema: CAPTURE_SERVICE_VERSION,
        policyVersion,
        optIn: policy.getOptIn(),
        previews: { total: snapshots.length, byState },
        auditSink: {
          configured: sinkWrite !== null,
          delivered: auditDelivered,
          failures: auditFailures,
          watermarkSeq: auditWatermark,
          lastErrorCode: auditLastErrorCode,
        },
      };
    } finally { pumpAudit(); }
  }

  return Object.freeze({
    previewFinder,
    previewScreenshot,
    consent,
    getDispatch,
    executeDispatch,
    getPreview,
    requestPermission,
    resolvePermission,
    cancel,
    deny,
    revoke,
    revokeAll,
    complete,
    fail: failDispatch,
    list,
    audit,
    getOptIn,
    setOptIn,
    pruneExpired,
    status,
  });
}
