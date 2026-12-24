// V6.4 §9 — opt-in Finder selection actions and screenshot shortcut actions.
//
// A deterministic, fail-closed preview/consent state machine for user-triggered
// capture actions. This module is pure in the sense that it performs no I/O,
// registers no timers, never captures a screen, never reads the clipboard and
// never sends or imports anything. The host supplies:
//
//   - `workspaceRoots(workspaceId)`: absolute workspace root directories;
//   - `allowedOrigins(...)`: exact web/app origins a screenshot may come from;
//   - `authorize(payload)`: synchronous permission/boundary hook, called once
//     for the preview and again immediately before dispatch (so a revoked
//     grant is enforced at the last possible moment);
//   - `canonicalizePath(path)`: optional real-path resolver (symlink escape
//     detection; lexical root checks cannot resolve symlinks by themselves).
//
// Nothing is dispatched until the caller has (1) received a preview from
// `begin()`, (2) satisfied the on-demand OS permission where one is required
// (`requestPermission` -> host asks macOS -> `resolvePermission`), and
// (3) echoed the exact preview digest back through `consent(..., {digest,
// confirm: true})`. Consent returns a single dispatch description bound to the
// previewed selection only. The host executes exactly that description and
// reports `complete()` or `fail()`.
//
// No Finder action runs on app launch and no screenshot action captures
// anything: every session starts from `begin(request)` after an explicit user
// trigger, and both action families are disabled until `optIn` enables them.
// Audit events carry ids/codes/counts only — never paths, image bytes, prompt
// text or clipboard content.

import { createHash, randomUUID } from 'node:crypto';

export class CapturePolicyError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'CapturePolicyError';
    this.code = code;
    if (details !== undefined) this.details = details;
    if (details && typeof details.previewId === 'string') this.previewId = details.previewId;
  }
}

const fail = (code, message, details) => {
  throw new CapturePolicyError(code, message, details);
};

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

const isPlainObject = (value) => {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

// ---------------------------------------------------------------------------
// Public constants
// ---------------------------------------------------------------------------

export const CAPTURE_POLICY_VERSION = 'shall-capture-policy-v1';
export const CAPTURE_PREVIEW_SCHEMA = 'shall.capture-policy.preview.v1';

export const CAPTURE_KINDS = Object.freeze(['finder', 'screenshot']);

export const CAPTURE_STATES = Object.freeze([
  'previewed',
  'permission_pending',
  'consented',
  'completed',
  'failed',
  'cancelled',
  'denied',
  'revoked',
  'expired',
]);

export const CAPTURE_TERMINAL_STATES = Object.freeze([
  'completed',
  'failed',
  'cancelled',
  'denied',
  'revoked',
  'expired',
]);

export const CAPTURE_PERMISSION_STATES = Object.freeze([
  'granted',
  'not-determined',
  'denied',
  'restricted',
]);

export const CAPTURE_LIMITS = Object.freeze({
  maxResources: 200,
  maxPathLength: 4096,
  maxDestinationLength: 1024,
  maxFileBytes: 1_000_000_000,
  maxTotalBytes: 2_000_000_000,
  maxScreenshotBytes: 25 * 1024 * 1024,
  maxImageDimension: 32768,
  maxImagePixels: 100_000_000,
  maxRedactions: 100,
  maxReasonLength: 200,
  defaultPreviewTtlMs: 300_000,
  minPreviewTtlMs: 1_000,
  maxPreviewTtlMs: 86_400_000,
  defaultMaxAuditEvents: 2_000,
  minAuditEvents: 10,
  maxAuditEvents: 100_000,
});

export const CAPTURE_GUARANTEES = Object.freeze({
  optInDefaultOff: true,
  userTriggeredOnly: true,
  backgroundCapture: false,
  clipboardPolling: false,
  explicitPreviewBeforeConsent: true,
  explicitConsentBeforeDispatch: true,
  selectedResourcesOnly: true,
  permissionRequestedOnDemand: true,
  silentSendOrImport: false,
});

// Finder actions are declared in the order shown to the owner. A descriptor's
// static metadata is part of the preview plan shown before consent.
const CATALOG_SOURCE = {
  open_with_shall: {
    kind: 'finder',
    label: 'Open with Vanthor',
    accepts: ['file', 'folder'],
    target: 'shall',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Open the selected items in Vanthor without copying them.',
    sideEffects: ['Open the selected items in Vanthor.'],
  },
  add_to_workspace: {
    kind: 'finder',
    label: 'Add to Workspace',
    accepts: ['file', 'folder'],
    target: 'workspace',
    writesWorkspace: true,
    requiresDestination: true,
    description: 'Copy the selected items into the chosen workspace destination after explicit consent.',
    sideEffects: ['Copy the selected items into the chosen workspace destination.'],
  },
  analyze_project: {
    kind: 'finder',
    label: 'Analyze Project',
    accepts: ['file', 'folder'],
    target: 'analysis',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Analyze only the selected project items.',
    sideEffects: ['Read the selected items for a local analysis session.'],
  },
  review_code: {
    kind: 'finder',
    label: 'Review Code',
    accepts: ['file'],
    target: 'review',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Review only the selected code files.',
    sideEffects: ['Read the selected code files for review.'],
  },
  explain_folder: {
    kind: 'finder',
    label: 'Explain Folder',
    accepts: ['folder'],
    target: 'explanation',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Explain only the selected folder.',
    sideEffects: ['Read the selected folder for an explanation.'],
  },
  generate_documentation: {
    kind: 'finder',
    label: 'Generate Documentation',
    accepts: ['file', 'folder'],
    target: 'documentation',
    writesWorkspace: true,
    requiresDestination: true,
    description: 'Generate documentation for the selected items at the chosen workspace destination.',
    sideEffects: ['Write generated documentation under the chosen workspace destination.'],
  },
  new_coding_session: {
    kind: 'finder',
    label: 'New Coding Session',
    accepts: ['file', 'folder'],
    target: 'coding_session',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Create a coding session scoped to the selected items.',
    sideEffects: ['Create a new coding session seeded with the selected items.'],
  },
  import_game_project: {
    kind: 'finder',
    label: 'Import Game Project',
    accepts: ['folder'],
    target: 'game_studio',
    writesWorkspace: true,
    requiresDestination: true,
    description: 'Import the selected folder into Game Studio at the chosen workspace destination.',
    sideEffects: ['Import the selected folder as a game project.'],
  },
  ask_shall: {
    kind: 'finder',
    label: 'Ask Vanthor',
    accepts: ['file', 'folder'],
    target: 'conversation',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Attach the selected items to a Vanthor conversation.',
    sideEffects: ['Add the selected items to a Vanthor conversation.'],
  },
  ask_about: {
    kind: 'screenshot',
    label: 'Ask about',
    accepts: ['screenshot'],
    target: 'conversation',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Attach the reviewed screenshot to a conversation and ask about it.',
    sideEffects: ['Use the cropped, redacted screenshot in a Vanthor conversation.'],
  },
  improve_ui: {
    kind: 'screenshot',
    label: 'Improve UI',
    accepts: ['screenshot'],
    target: 'conversation',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Use the reviewed screenshot to suggest UI improvements.',
    sideEffects: ['Use the cropped, redacted screenshot for UI improvement analysis.'],
  },
  identify_issue: {
    kind: 'screenshot',
    label: 'Identify issue',
    accepts: ['screenshot'],
    target: 'conversation',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Use the reviewed screenshot to identify an issue.',
    sideEffects: ['Use the cropped, redacted screenshot for issue analysis.'],
  },
  extract_text: {
    kind: 'screenshot',
    label: 'Extract text',
    accepts: ['screenshot'],
    target: 'text_output',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Extract text from the reviewed screenshot.',
    sideEffects: ['Extract text from the cropped, redacted screenshot.'],
  },
  create_task: {
    kind: 'screenshot',
    label: 'Create task',
    accepts: ['screenshot'],
    target: 'task',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Create a task from the reviewed screenshot.',
    sideEffects: ['Create a task that references the cropped, redacted screenshot.'],
  },
  attach: {
    kind: 'screenshot',
    label: 'Attach',
    accepts: ['screenshot'],
    target: 'conversation_attachment',
    writesWorkspace: false,
    requiresDestination: false,
    description: 'Attach the reviewed screenshot to an existing conversation.',
    sideEffects: ['Attach the cropped, redacted screenshot to an existing conversation.'],
  },
};

export const CAPTURE_ACTION_CATALOG = Object.freeze(Object.fromEntries(
  Object.entries(CATALOG_SOURCE).map(([id, descriptor]) => [
    id,
    Object.freeze({
      id,
      ...descriptor,
      accepts: Object.freeze([...descriptor.accepts]),
      sideEffects: Object.freeze([...descriptor.sideEffects]),
    }),
  ]),
));

export const CAPTURE_ACTION_IDS = Object.freeze(Object.keys(CAPTURE_ACTION_CATALOG));
export const FINDER_ACTIONS = Object.freeze(
  CAPTURE_ACTION_IDS.filter((id) => CAPTURE_ACTION_CATALOG[id].kind === 'finder'),
);
export const SCREENSHOT_ACTIONS = Object.freeze(
  CAPTURE_ACTION_IDS.filter((id) => CAPTURE_ACTION_CATALOG[id].kind === 'screenshot'),
);
export const CAPTURE_ACTION_LABELS = Object.freeze(Object.fromEntries(
  CAPTURE_ACTION_IDS.map((id) => [id, CAPTURE_ACTION_CATALOG[id].label]),
));

const ALLOWED_IMAGE_TYPES = Object.freeze({
  'image/png': true,
  'image/jpeg': true,
  'image/webp': true,
});

const SCREENSHOT_PERMISSION_ID = 'screen_recording';

// ---------------------------------------------------------------------------
// Validation helpers (exported so hosts and tests can share one definition)
// ---------------------------------------------------------------------------

function assertKeys(object, allowed, label, code = 'capture/invalid-request') {
  for (const key of Object.keys(object)) {
    if (allowed.includes(key)) continue;
    const shown = String(key).replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 64);
    fail(code, `${label} has an unexpected field: ${shown}`);
  }
}

export function sanitizeReason(reason, fallback = '') {
  if (typeof reason !== 'string') return fallback;
  let clean = reason.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  clean = clean
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, '[redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\b(password|passwd|token|secret|api[_-]?key)\s*[:=]\s*\S+/gi, '[redacted]')
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/gi, '[redacted]');
  return clean.slice(0, CAPTURE_LIMITS.maxReasonLength);
}

function reasonFrom(details) {
  if (details.reason === undefined) return '';
  if (typeof details.reason !== 'string') {
    fail('capture/invalid-request', 'reason must be a string when provided');
  }
  return sanitizeReason(details.reason);
}

// Canonical absolute POSIX path. Traversal is rejected rather than resolved:
// `.`/`..` segments, encoded dots/slashes, backslashes, NUL/control characters
// and relative paths are all errors. A trailing slash is dropped.
export function normalizeAbsolutePath(value, label = 'path') {
  if (typeof value !== 'string') fail('capture/invalid-path', `${label} must be a string`);
  if (value.length === 0 || value.length > CAPTURE_LIMITS.maxPathLength) {
    fail('capture/invalid-path', `${label} must be 1-${CAPTURE_LIMITS.maxPathLength} characters`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) fail('capture/invalid-path', `${label} contains control characters`);
  if (value.startsWith('~')) fail('capture/invalid-path', `${label} must not depend on ~ expansion`);
  if (!value.startsWith('/')) fail('capture/invalid-path', `${label} must be absolute`);
  if (value.includes('\\')) fail('capture/invalid-path', `${label} must use POSIX separators`);
  if (/%2e|%2f|%5c/i.test(value)) fail('capture/path-traversal', `${label} must not contain percent-encoded traversal`);
  if (value === '/') return '/';

  const body = value.replace(/\/+$/, '').slice(1);
  const parts = body.split('/');
  for (const part of parts) {
    if (part === '') fail('capture/invalid-path', `${label} must not contain empty path segments`);
    if (part === '.' || part === '..') fail('capture/path-traversal', `${label} must not contain . or .. segments`);
  }
  return `/${parts.join('/')}`;
}

// Segment-aware containment: `/work/project-evil` is NOT inside `/work/project`.
export function isPathWithinRoot(path, root) {
  const normalizedPath = normalizeAbsolutePath(path);
  const normalizedRoot = normalizeAbsolutePath(root);
  if (normalizedPath === normalizedRoot) return true;
  if (normalizedRoot === '/') return true;
  return normalizedPath.startsWith(`${normalizedRoot}/`);
}

function normalizeRoots(roots) {
  const source = typeof roots === 'string' ? [roots] : roots;
  if (!Array.isArray(source) || source.length === 0) {
    fail('capture/roots-unavailable', 'no workspace roots are configured for this workspace');
  }
  if (source.length > 64) fail('capture/roots-unavailable', 'too many workspace roots');
  const out = [];
  for (const raw of source) {
    let normalized;
    if (typeof raw !== 'string') fail('capture/roots-unavailable', 'workspace roots must be absolute path strings');
    try {
      normalized = normalizeAbsolutePath(raw, 'workspace root');
    } catch {
      fail('capture/roots-unavailable', 'a workspace root is not a valid absolute path');
    }
    if (normalized === '/') {
      fail('capture/roots-unavailable', 'the filesystem root cannot be a workspace boundary');
    }
    if (!out.includes(normalized)) out.push(normalized);
  }
  return out;
}

export function normalizeFinderSelection(resources) {
  if (!Array.isArray(resources) || resources.length === 0) {
    fail('capture/invalid-selection', 'selection must be a non-empty array of selected resources');
  }
  if (resources.length > CAPTURE_LIMITS.maxResources) {
    fail('capture/selection-too-large', `selection is limited to ${CAPTURE_LIMITS.maxResources} resources`);
  }
  const byPath = new Map();
  let totalBytes = 0;
  for (let index = 0; index < resources.length; index += 1) {
    const raw = resources[index];
    let item;
    if (typeof raw === 'string') {
      item = { path: raw };
    } else if (isPlainObject(raw)) {
      assertKeys(raw, ['path', 'kind', 'sizeBytes'], `selection[${index}]`);
      item = raw;
    } else {
      fail('capture/invalid-resource', `selection[${index}] must be a path string or a plain object`);
    }
    const path = normalizeAbsolutePath(item.path, `selection[${index}].path`);
    if (path === '/') fail('capture/path-outside-roots', 'selecting the filesystem root is not allowed');
    if (byPath.has(path)) fail('capture/duplicate-resource', 'selection contains the same resource more than once');
    const kind = item.kind === undefined ? 'file' : item.kind;
    if (kind !== 'file' && kind !== 'folder') {
      fail('capture/resource-kind-not-allowed', `selection[${index}].kind must be file or folder`);
    }
    let sizeBytes = null;
    if (item.sizeBytes !== undefined) {
      if (!Number.isSafeInteger(item.sizeBytes) || item.sizeBytes < 0 || item.sizeBytes > CAPTURE_LIMITS.maxFileBytes) {
        fail('capture/invalid-resource', `selection[${index}].sizeBytes is out of range`);
      }
      sizeBytes = item.sizeBytes;
      totalBytes += sizeBytes;
    }
    if (totalBytes > CAPTURE_LIMITS.maxTotalBytes) {
      fail('capture/selection-too-large', 'selected resource metadata is unreasonably large');
    }
    byPath.set(path, {
      path,
      name: path.slice(path.lastIndexOf('/') + 1),
      kind,
      sizeBytes,
    });
  }
  return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function normalizeDestination(destination) {
  if (typeof destination !== 'string' || destination.length === 0) {
    fail('capture/invalid-destination', 'destination must be a non-empty relative path');
  }
  if (destination.length > CAPTURE_LIMITS.maxDestinationLength) {
    fail('capture/invalid-destination', 'destination is too long');
  }
  if (/[\u0000-\u001f\u007f]/.test(destination)) fail('capture/invalid-destination', 'destination contains control characters');
  if (destination.startsWith('/') || destination.startsWith('~')) {
    fail('capture/invalid-destination', 'destination must be relative to the workspace root');
  }
  if (destination.includes('\\')) fail('capture/invalid-destination', 'destination must use POSIX separators');
  if (/%2e|%2f|%5c/i.test(destination)) fail('capture/path-traversal', 'destination must not contain percent-encoded traversal');
  const parts = destination.split('/');
  for (const part of parts) {
    if (part === '.' || part === '..') fail('capture/path-traversal', 'destination must not contain . or .. segments');
    if (part === '') fail('capture/invalid-destination', 'destination must not contain empty path segments');
  }
  return parts.join('/');
}

// Origin is either a browser origin (`https://host[:port]`, exact URL origin
// only — no path, query, fragment or credentials) or a native app identity
// (`app:<bundle-id>`). The host must allow the exact normalized value.
export function normalizeOrigin(value) {
  if (typeof value !== 'string') fail('capture/invalid-origin', 'screenshot origin must be a string');
  if (value.length < 3 || value.length > 2048 || /[\u0000-\u001f\u007f\s\\]/.test(value)) {
    fail('capture/invalid-origin', 'screenshot origin is malformed');
  }
  if (value.startsWith('app:')) {
    const bundle = value.slice(4);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(bundle)) {
      fail('capture/invalid-origin', 'app origin must be app:<bundle-id>');
    }
    return `app:${bundle.toLowerCase()}`;
  }
  if (value.includes('?') || value.includes('#')) fail('capture/invalid-origin', 'origin must not include a query or fragment');
  let url;
  try {
    url = new URL(value);
  } catch {
    fail('capture/invalid-origin', 'screenshot origin is not a valid URL origin');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    fail('capture/invalid-origin', 'screenshot origin must use http(s) or app:<bundle-id>');
  }
  if (!url.hostname || url.username || url.password) {
    fail('capture/invalid-origin', 'screenshot origin must not carry credentials');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    fail('capture/invalid-origin', 'screenshot origin must be an origin only (no path, query or fragment)');
  }
  return url.origin;
}

export function normalizeCrop(crop, image) {
  if (!image || !Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height)) {
    fail('capture/invalid-image', 'image dimensions are required before a crop can be validated');
  }
  if (crop === undefined || crop === null) {
    return { x: 0, y: 0, width: image.width, height: image.height };
  }
  if (!isPlainObject(crop)) fail('capture/invalid-crop', 'crop must be a plain object');
  assertKeys(crop, ['x', 'y', 'width', 'height'], 'crop', 'capture/invalid-crop');
  for (const key of ['x', 'y', 'width', 'height']) {
    if (!Number.isSafeInteger(crop[key])) fail('capture/invalid-crop', `crop.${key} must be an integer`);
  }
  if (crop.x < 0 || crop.y < 0 || crop.width < 1 || crop.height < 1) {
    fail('capture/invalid-crop', 'crop must have non-negative x/y and positive width/height');
  }
  if (crop.x + crop.width > image.width || crop.y + crop.height > image.height) {
    fail('capture/invalid-crop', 'crop extends beyond the screenshot bounds');
  }
  return { x: crop.x, y: crop.y, width: crop.width, height: crop.height };
}

// Redaction rectangles are in source-image pixel coordinates and must lie
// inside the previewed crop. They are metadata for the host's renderer; the
// policy never handles screenshot pixels.
export function normalizeRedactions(redactions, crop) {
  if (redactions === undefined || redactions === null) return [];
  if (!Array.isArray(redactions)) fail('capture/invalid-redaction', 'redactions must be an array');
  if (redactions.length > CAPTURE_LIMITS.maxRedactions) {
    fail('capture/invalid-redaction', `at most ${CAPTURE_LIMITS.maxRedactions} redactions are allowed`);
  }
  return redactions.map((raw, index) => {
    if (!isPlainObject(raw)) fail('capture/invalid-redaction', `redactions[${index}] must be a plain object`);
    assertKeys(raw, ['x', 'y', 'width', 'height', 'reason'], `redactions[${index}]`, 'capture/invalid-redaction');
    for (const key of ['x', 'y', 'width', 'height']) {
      if (!Number.isSafeInteger(raw[key])) fail('capture/invalid-redaction', `redactions[${index}].${key} must be an integer`);
    }
    if (raw.x < 0 || raw.y < 0 || raw.width < 1 || raw.height < 1) {
      fail('capture/invalid-redaction', `redactions[${index}] must have non-negative x/y and positive width/height`);
    }
    if (
      raw.x < crop.x || raw.y < crop.y
      || raw.x + raw.width > crop.x + crop.width
      || raw.y + raw.height > crop.y + crop.height
    ) {
      fail('capture/invalid-redaction', `redactions[${index}] must lie inside the crop`);
    }
    let reason = null;
    if (raw.reason !== undefined) {
      if (typeof raw.reason !== 'string' || raw.reason.length > CAPTURE_LIMITS.maxReasonLength) {
        fail('capture/invalid-redaction', `redactions[${index}].reason must be a short string`);
      }
      reason = sanitizeReason(raw.reason) || null;
    }
    return { x: raw.x, y: raw.y, width: raw.width, height: raw.height, reason };
  });
}

function normalizeImage(image) {
  if (!isPlainObject(image)) fail('capture/invalid-image', 'image metadata must be a plain object');
  assertKeys(image, ['mimeType', 'width', 'height', 'byteLength'], 'image', 'capture/invalid-image');
  if (typeof image.mimeType !== 'string') {
    fail('capture/unsupported-format', 'image mimeType must be image/png, image/jpeg or image/webp');
  }
  const mimeType = image.mimeType.trim().toLowerCase();
  if (!hasOwn(ALLOWED_IMAGE_TYPES, mimeType)) {
    fail('capture/unsupported-format', 'image mimeType must be image/png, image/jpeg or image/webp');
  }
  const { width, height } = image;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
    || width > CAPTURE_LIMITS.maxImageDimension || height > CAPTURE_LIMITS.maxImageDimension) {
    fail('capture/invalid-image', 'image width and height must be positive bounded integers');
  }
  if (width * height > CAPTURE_LIMITS.maxImagePixels) {
    fail('capture/invalid-image', 'image pixel count exceeds the limit');
  }
  let byteLength = null;
  if (image.byteLength !== undefined) {
    if (!Number.isSafeInteger(image.byteLength) || image.byteLength < 1 || image.byteLength > CAPTURE_LIMITS.maxScreenshotBytes) {
      fail('capture/invalid-image', 'image byteLength is out of range');
    }
    byteLength = image.byteLength;
  }
  return { mimeType, width, height, byteLength, pixelCount: width * height };
}

function normalizeWorkspaceId(value) {
  if (typeof value !== 'string') fail('capture/invalid-request', 'workspaceId must be a non-empty string');
  if (/[\u0000-\u001f\u007f]/.test(value)) fail('capture/invalid-request', 'workspaceId contains control characters');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200) fail('capture/invalid-request', 'workspaceId must be 1-200 characters');
  return trimmed;
}

function normalizeOptInPatch(patch, base) {
  if (!isPlainObject(patch)) fail('capture/invalid-opt-in', 'optIn must be a plain object');
  const keys = Object.keys(patch);
  if (keys.length === 0) fail('capture/invalid-opt-in', 'optIn must name finder and/or screenshots');
  for (const key of keys) {
    if (key !== 'finder' && key !== 'screenshots') {
      fail('capture/invalid-opt-in', `optIn has an unexpected field: ${String(key).slice(0, 32)}`);
    }
    if (typeof patch[key] !== 'boolean') fail('capture/invalid-opt-in', `optIn.${key} must be a boolean`);
  }
  return { ...base, ...patch };
}

// ---------------------------------------------------------------------------
// Deterministic serialization / digests
// ---------------------------------------------------------------------------

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
    return out;
  }
  return value;
}

function joinRoot(root, relative) {
  return normalizeAbsolutePath(`${root === '/' ? '' : root}/${relative}`, 'destination path');
}

const iso = (ms) => new Date(ms).toISOString();

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

export class CapturePolicy {
  #optIn;
  #workspaceRoots;
  #allowedOrigins;
  #authorizeHook;
  #canonicalizePath;
  #now;
  #previewTtlMs;
  #maxAuditEvents;
  #idFactory;
  #previews;
  #events;
  #sequence;

  constructor(options = {}) {
    if (!isPlainObject(options)) fail('capture/invalid-options', 'options must be a plain object');
    assertKeys(options, [
      'optIn', 'workspaceRoots', 'allowedOrigins', 'authorize', 'canonicalizePath',
      'now', 'previewTtlMs', 'maxAuditEvents', 'idFactory',
    ], 'options', 'capture/invalid-options');

    this.#optIn = { finder: false, screenshots: false };
    if (options.optIn !== undefined) this.#optIn = normalizeOptInPatch(options.optIn, this.#optIn);

    this.#workspaceRoots = options.workspaceRoots ?? null;
    if (this.#workspaceRoots !== null && typeof this.#workspaceRoots !== 'function' && !isPlainObject(this.#workspaceRoots)) {
      fail('capture/invalid-options', 'workspaceRoots must be an object, a function or omitted');
    }
    this.#allowedOrigins = options.allowedOrigins ?? null;
    if (this.#allowedOrigins !== null && typeof this.#allowedOrigins !== 'function'
      && !Array.isArray(this.#allowedOrigins) && !isPlainObject(this.#allowedOrigins)) {
      fail('capture/invalid-options', 'allowedOrigins must be an array, an object, a function or omitted');
    }
    this.#authorizeHook = options.authorize ?? null;
    if (this.#authorizeHook !== null && typeof this.#authorizeHook !== 'function') {
      fail('capture/invalid-options', 'authorize must be a function or omitted');
    }
    this.#canonicalizePath = options.canonicalizePath ?? null;
    if (this.#canonicalizePath !== null && typeof this.#canonicalizePath !== 'function') {
      fail('capture/invalid-options', 'canonicalizePath must be a function or omitted');
    }
    this.#now = options.now ?? (() => new Date());
    if (typeof this.#now !== 'function') fail('capture/invalid-options', 'now must be a function');

    this.#previewTtlMs = options.previewTtlMs ?? CAPTURE_LIMITS.defaultPreviewTtlMs;
    if (!Number.isSafeInteger(this.#previewTtlMs)
      || this.#previewTtlMs < CAPTURE_LIMITS.minPreviewTtlMs
      || this.#previewTtlMs > CAPTURE_LIMITS.maxPreviewTtlMs) {
      fail('capture/invalid-options', 'previewTtlMs is outside the allowed range');
    }
    this.#maxAuditEvents = options.maxAuditEvents ?? CAPTURE_LIMITS.defaultMaxAuditEvents;
    if (!Number.isSafeInteger(this.#maxAuditEvents)
      || this.#maxAuditEvents < CAPTURE_LIMITS.minAuditEvents
      || this.#maxAuditEvents > CAPTURE_LIMITS.maxAuditEvents) {
      fail('capture/invalid-options', 'maxAuditEvents is outside the allowed range');
    }
    this.#idFactory = options.idFactory ?? null;
    if (this.#idFactory !== null && typeof this.#idFactory !== 'function') {
      fail('capture/invalid-options', 'idFactory must be a function or omitted');
    }

    this.#previews = new Map();
    this.#events = [];
    this.#sequence = 0;
  }

  // -- opt-in -------------------------------------------------------------

  getOptIn() {
    return { finder: this.#optIn.finder, screenshots: this.#optIn.screenshots };
  }

  // Enabling is explicit. Disabling immediately revokes active previews of
  // that kind so a withdrawn opt-in can never be dispatched by a stale UI.
  setOptIn(patch) {
    const previous = this.#optIn;
    const next = normalizeOptInPatch(patch, previous);
    this.#optIn = next;
    const at = this.#nowMs();
    this.#pushEvent('opt_in_changed', null, { ...next }, at);
    const revokedIds = [];
    for (const rec of this.#previews.values()) {
      const key = rec.kind === 'finder' ? 'finder' : 'screenshots';
      if (next[key] === false && !CAPTURE_TERMINAL_STATES.includes(rec.state)) {
        if (this.#expireIfDue(rec, at)) continue;
        rec.state = 'revoked';
        rec.updatedAtMs = at;
        rec.dispatch = null;
        rec.closure = { state: 'revoked', by: 'opt_in', code: 'capture/feature-disabled', at: iso(at) };
        this.#pushEvent('preview_revoked', rec, { reason: 'opt_in_disabled' }, at);
        revokedIds.push(rec.previewId);
      }
    }
    return { optIn: this.getOptIn(), revokedIds };
  }

  // -- preview ------------------------------------------------------------

  begin(request) {
    const at = this.#nowMs();
    if (!isPlainObject(request)) fail('capture/invalid-request', 'request must be a plain object');
    const { kind } = request;
    if (kind !== 'finder' && kind !== 'screenshot') {
      fail('capture/invalid-request', 'kind must be finder or screenshot');
    }
    const { action } = request;
    if (typeof action !== 'string' || !hasOwn(CAPTURE_ACTION_CATALOG, action)) {
      fail('capture/unknown-action', 'unknown capture action');
    }
    const descriptor = CAPTURE_ACTION_CATALOG[action];
    if (descriptor.kind !== kind) fail('capture/kind-mismatch', `${action} is not a ${kind} action`);

    const allowed = ['kind', 'action', 'workspaceId'];
    if (kind === 'finder') {
      allowed.push('selection');
      if (descriptor.requiresDestination) allowed.push('destination');
    } else {
      allowed.push('image', 'origin', 'crop', 'redactions', 'permission');
    }
    assertKeys(request, allowed, 'request');

    const optInKey = kind === 'finder' ? 'finder' : 'screenshots';
    if (this.#optIn[optInKey] !== true) {
      fail('capture/feature-disabled', `${kind} actions are not enabled; the owner must opt in`);
    }

    const workspaceId = normalizeWorkspaceId(request.workspaceId);
    let resources = [];
    let screenshot = null;
    let destination = null;
    let permission = { id: null, required: false, state: 'not-required', requestedAtMs: null, resolvedAtMs: null };

    if (kind === 'finder') {
      resources = normalizeFinderSelection(request.selection);
      for (const resource of resources) {
        if (!descriptor.accepts.includes(resource.kind)) {
          fail('capture/resource-kind-not-allowed', `${descriptor.label} does not accept ${resource.kind} selections`);
        }
      }
      const roots = this.#rootsFor(workspaceId, action, 'preview');
      for (const resource of resources) {
        if (resource.path === '/' || !roots.some((root) => isPathWithinRoot(resource.path, root))) {
          fail('capture/path-outside-roots', 'a selected resource is outside the authorized workspace roots');
        }
      }
      if (this.#canonicalizePath) {
        for (let index = 0; index < resources.length; index += 1) {
          let canonicalRaw;
          try {
            canonicalRaw = this.#canonicalizePath(resources[index].path);
          } catch {
            fail('capture/path-escape', 'a selected resource could not be resolved inside the workspace');
          }
          let canonicalPath;
          try {
            canonicalPath = normalizeAbsolutePath(canonicalRaw, 'canonical path');
          } catch {
            fail('capture/path-escape', 'a selected resource resolves to an invalid path');
          }
          if (canonicalPath === '/' || !roots.some((root) => isPathWithinRoot(canonicalPath, root))) {
            fail('capture/path-escape', 'a selected resource escapes the workspace after resolving links');
          }
          resources[index] = { ...resources[index], canonicalPath };
        }
      }
      if (descriptor.requiresDestination) {
        if (request.destination === undefined) {
          fail('capture/destination-required', `${descriptor.label} requires an explicit relative workspace destination`);
        }
        const relative = normalizeDestination(request.destination);
        destination = { relative, root: roots[0], path: joinRoot(roots[0], relative) };
      }
    } else {
      screenshot = normalizeScreenshot(request);
      const origins = this.#originsFor(workspaceId, action, 'preview');
      if (!origins.includes(screenshot.origin)) {
        fail('capture/origin-not-allowed', 'the screenshot origin is not in the workspace allowlist');
      }
      const permissionState = normalizeScreenshotPermission(request.permission);
      permission = {
        id: SCREENSHOT_PERMISSION_ID,
        required: true,
        state: permissionState,
        requestedAtMs: null,
        resolvedAtMs: null,
      };
    }

    const previewId = this.#freshId('cp_');
    const rec = {
      previewId,
      state: 'previewed',
      action,
      kind,
      workspaceId,
      createdAtMs: at,
      updatedAtMs: at,
      expiresAtMs: at + this.#previewTtlMs,
      resources,
      screenshot,
      destination,
      permission,
      authorization: null,
      consent: null,
      dispatch: null,
      outcome: null,
      closure: null,
    };
    this.#previews.set(previewId, rec);
    this.#pushEvent('preview_created', rec, {
      resourceCount: resources.length,
      permissionRequired: permission.required,
    }, at);

    const authorized = this.#authorize(rec, 'preview');
    if (!authorized.allowed) {
      rec.state = 'denied';
      rec.updatedAtMs = at;
      rec.closure = {
        state: 'denied', by: 'authorization', code: 'capture/authorization-denied', at: iso(at),
      };
      this.#pushEvent('authorization_denied', rec, { operation: 'preview' }, at);
      throw new CapturePolicyError(
        'capture/authorization-denied',
        'the workspace authorization hook denied this capture action',
        { previewId },
      );
    }
    rec.authorization = { preview: { checkedAtMs: at, grantId: authorized.grantId }, dispatch: null };
    return this.#snapshot(rec, at);
  }

  getPreview(previewId) {
    if (typeof previewId !== 'string' || !this.#previews.has(previewId)) return null;
    const rec = this.#previews.get(previewId);
    const at = this.#nowMs();
    this.#expireIfDue(rec, at);
    return this.#snapshot(rec, at);
  }

  listPreviews() {
    const at = this.#nowMs();
    const out = [];
    for (const rec of this.#previews.values()) {
      this.#expireIfDue(rec, at);
      out.push(this.#snapshot(rec, at));
    }
    return out;
  }

  // -- on-demand permission ----------------------------------------------

  // Call only after the user explicitly asks to grant the OS permission. The
  // returned state is `permission_pending`: the host now asks macOS and calls
  // resolvePermission(previewId, {granted: true|false}) with the answer.
  requestPermission(previewId) {
    const rec = this.#load(previewId);
    const at = this.#nowMs();
    this.#expireIfDue(rec, at);
    if (rec.state === 'expired') fail('capture/expired', 'the preview has expired; start again');
    this.#assertState(rec, ['previewed'], 'request a permission');
    if (!rec.permission.required) {
      fail('capture/permission-not-needed', 'this action does not need an OS permission request');
    }
    if (rec.permission.state === 'granted') {
      fail('capture/permission-not-needed', 'the required permission is already granted');
    }
    if (rec.permission.state === 'denied' || rec.permission.state === 'restricted') {
      fail('capture/permission-denied', 'the OS permission is denied or restricted; it can only be changed in System Settings');
    }
    rec.state = 'permission_pending';
    rec.permission.requestedAtMs = at;
    rec.updatedAtMs = at;
    this.#pushEvent('permission_requested', rec, { permission: rec.permission.id }, at);
    return this.#snapshot(rec, at);
  }

  resolvePermission(previewId, decision) {
    if (!isPlainObject(decision)) fail('capture/invalid-request', 'permission decision must be a plain object');
    assertKeys(decision, ['granted'], 'permission decision');
    if (typeof decision.granted !== 'boolean') {
      fail('capture/invalid-request', 'permission decision.granted must be true or false');
    }
    const rec = this.#load(previewId);
    const at = this.#nowMs();
    this.#expireIfDue(rec, at);
    if (rec.state === 'expired') fail('capture/expired', 'the preview has expired; start again');
    this.#assertState(rec, ['permission_pending'], 'resolve a permission');
    rec.permission.resolvedAtMs = at;
    rec.updatedAtMs = at;
    if (decision.granted) {
      rec.permission.state = 'granted';
      rec.state = 'previewed';
      this.#pushEvent('permission_resolved', rec, { permission: rec.permission.id, granted: true }, at);
    } else {
      rec.permission.state = 'denied';
      rec.state = 'denied';
      rec.closure = { state: 'denied', by: 'permission', code: 'capture/permission-denied', at: iso(at) };
      this.#pushEvent('permission_resolved', rec, { permission: rec.permission.id, granted: false }, at);
      this.#pushEvent('preview_denied', rec, { by: 'permission' }, at);
    }
    return this.#snapshot(rec, at);
  }

  // -- consent and dispatch ----------------------------------------------

  // The only way to obtain a dispatch description. Requires the caller to
  // echo the exact digest from the preview the user saw, plus confirm: true.
  // Workspace/origin authorization and live path containment are re-checked
  // here, so revoking any of them after the preview blocks the dispatch.
  consent(previewId, approval) {
    const rec = this.#load(previewId);
    const at = this.#nowMs();
    this.#expireIfDue(rec, at);
    if (rec.state === 'expired') fail('capture/expired', 'the preview has expired; start again');
    this.#assertState(rec, ['previewed'], 'consent');
    if (!isPlainObject(approval)) fail('capture/invalid-request', 'consent must be a plain object');
    assertKeys(approval, ['digest', 'confirm'], 'consent');
    if (approval.confirm !== true) {
      fail('capture/confirmation-required', 'explicit confirmation (confirm: true) is required before dispatch');
    }
    if (this.#permissionSatisfied(rec) !== true) {
      fail('capture/permission-required', 'the required OS permission has not been granted');
    }
    if (typeof approval.digest !== 'string' || approval.digest.length !== 64) {
      fail('capture/preview-changed', 'consent must echo the preview digest shown to the user');
    }
    const digest = this.#digest(rec);
    if (approval.digest !== digest) {
      fail('capture/preview-changed', 'the preview changed; show the updated preview again before consent');
    }

    // Re-check the moving parts immediately before authorizing dispatch.
    if (rec.kind === 'finder') {
      let roots;
      try {
        roots = this.#rootsFor(rec.workspaceId, rec.action, 'dispatch');
      } catch {
        this.#revokeForAuthorization(rec, at, 'roots-unavailable');
      }
      let escaped = false;
      for (const resource of rec.resources) {
        if (resource.path === '/' || !roots.some((root) => isPathWithinRoot(resource.path, root))) {
          escaped = true;
          break;
        }
        if (this.#canonicalizePath) {
          let canonicalPath;
          try {
            canonicalPath = normalizeAbsolutePath(this.#canonicalizePath(resource.path), 'canonical path');
          } catch {
            escaped = true;
            break;
          }
          if (canonicalPath !== resource.canonicalPath) this.#revokeForAuthorization(rec, at, 'path-changed');
          if (!roots.some((root) => isPathWithinRoot(canonicalPath, root))) {
            escaped = true;
            break;
          }
        }
      }
      if (escaped) this.#revokeForAuthorization(rec, at, 'path-outside-roots');
      if (rec.destination) {
        const expected = joinRoot(roots[0], rec.destination.relative);
        if (expected !== rec.destination.path || roots[0] !== rec.destination.root) {
          this.#revokeForAuthorization(rec, at, 'destination-changed');
        }
      }
    } else {
      let origins;
      try {
        origins = this.#originsFor(rec.workspaceId, rec.action, 'dispatch');
      } catch {
        this.#revokeForAuthorization(rec, at, 'origins-unavailable');
      }
      if (!origins.includes(rec.screenshot.origin)) {
        this.#revokeForAuthorization(rec, at, 'origin-revoked');
      }
    }
    const authorized = this.#authorize(rec, 'dispatch');
    if (!authorized.allowed) this.#revokeForAuthorization(rec, at, 'hook-denied');

    const descriptor = CAPTURE_ACTION_CATALOG[rec.action];
    const dispatchId = this.#freshId('cd_');
    rec.consent = { digest, consentedAtMs: at };
    rec.authorization.dispatch = { checkedAtMs: at, grantId: authorized.grantId };
    rec.state = 'consented';
    rec.updatedAtMs = at;
    rec.dispatch = {
      dispatchId,
      previewId: rec.previewId,
      previewDigest: digest,
      action: rec.action,
      kind: rec.kind,
      label: descriptor.label,
      workspaceId: rec.workspaceId,
      resources: structuredClone(rec.resources),
      screenshot: structuredClone(rec.screenshot),
      destination: structuredClone(rec.destination),
      grantId: authorized.grantId,
      authorizedAt: iso(at),
      target: descriptor.target,
      writesWorkspace: descriptor.writesWorkspace,
      requiresDestination: descriptor.requiresDestination,
      sideEffects: [...descriptor.sideEffects],
      selectedResourcesOnly: true,
      backgroundCapture: false,
      clipboardPolling: false,
    };
    this.#pushEvent('consent_granted', rec, { dispatchId, grantId: authorized.grantId ?? undefined }, at);
    return this.#snapshot(rec, at);
  }

  complete(previewId) {
    const rec = this.#load(previewId);
    const at = this.#nowMs();
    this.#expireIfDue(rec, at);
    if (rec.state === 'expired') fail('capture/expired', 'the preview has expired; start again');
    this.#assertState(rec, ['consented'], 'complete');
    const dispatchId = rec.dispatch ? rec.dispatch.dispatchId : null;
    rec.state = 'completed';
    rec.updatedAtMs = at;
    rec.outcome = { status: 'completed', at: iso(at), dispatchId };
    rec.closure = { state: 'completed', at: iso(at), code: 'completed' };
    rec.dispatch = null;
    this.#pushEvent('dispatch_completed', rec, { dispatchId }, at);
    return this.#snapshot(rec, at);
  }

  fail(previewId, details = {}) {
    if (!isPlainObject(details)) fail('capture/invalid-request', 'failure details must be a plain object');
    assertKeys(details, ['reason'], 'failure details');
    const reason = reasonFrom(details);
    const rec = this.#load(previewId);
    const at = this.#nowMs();
    this.#expireIfDue(rec, at);
    if (rec.state === 'expired') fail('capture/expired', 'the preview has expired; start again');
    this.#assertState(rec, ['consented'], 'fail');
    const dispatchId = rec.dispatch ? rec.dispatch.dispatchId : null;
    rec.state = 'failed';
    rec.updatedAtMs = at;
    rec.outcome = { status: 'failed', at: iso(at), dispatchId, reason: reason || null };
    rec.closure = { state: 'failed', at: iso(at), code: 'dispatch-failed', reason: reason || null };
    rec.dispatch = null;
    this.#pushEvent('dispatch_failed', rec, { dispatchId, reason: reason || undefined }, at);
    return this.#snapshot(rec, at);
  }

  // -- cancellation, denial and revocation ---------------------------------

  cancel(previewId, details = {}) {
    if (!isPlainObject(details)) fail('capture/invalid-request', 'cancel details must be a plain object');
    assertKeys(details, ['reason'], 'cancel details');
    const reason = reasonFrom(details);
    const rec = this.#load(previewId);
    const at = this.#nowMs();
    this.#expireIfDue(rec, at);
    if (rec.state === 'expired') fail('capture/expired', 'the preview has expired; start again');
    this.#assertState(rec, ['previewed', 'permission_pending', 'consented'], 'cancel');
    const previous = rec.state;
    rec.state = 'cancelled';
    rec.updatedAtMs = at;
    rec.dispatch = null;
    rec.closure = { state: 'cancelled', at: iso(at), code: 'cancelled', reason: reason || null };
    this.#pushEvent('preview_cancelled', rec, { from: previous, reason: reason || undefined }, at);
    return this.#snapshot(rec, at);
  }

  // The user declined the preview (before any dispatch authorization exists).
  deny(previewId, details = {}) {
    if (!isPlainObject(details)) fail('capture/invalid-request', 'deny details must be a plain object');
    assertKeys(details, ['reason'], 'deny details');
    const reason = reasonFrom(details);
    const rec = this.#load(previewId);
    const at = this.#nowMs();
    this.#expireIfDue(rec, at);
    if (rec.state === 'expired') fail('capture/expired', 'the preview has expired; start again');
    this.#assertState(rec, ['previewed', 'permission_pending'], 'deny');
    rec.state = 'denied';
    rec.updatedAtMs = at;
    rec.dispatch = null;
    rec.closure = { state: 'denied', by: 'user', code: 'user-denied', at: iso(at), reason: reason || null };
    this.#pushEvent('preview_denied', rec, { by: 'user', reason: reason || undefined }, at);
    return this.#snapshot(rec, at);
  }

  // Immediate revocation: blocks a future consent and invalidates any
  // outstanding dispatch description (a host must re-read state before acting).
  revoke(previewId, details = {}) {
    if (!isPlainObject(details)) fail('capture/invalid-request', 'revoke details must be a plain object');
    assertKeys(details, ['reason'], 'revoke details');
    const reason = reasonFrom(details);
    const rec = this.#load(previewId);
    const at = this.#nowMs();
    this.#expireIfDue(rec, at);
    if (rec.state === 'expired') fail('capture/expired', 'the preview has expired; start again');
    this.#assertState(rec, ['previewed', 'permission_pending', 'consented'], 'revoke');
    rec.state = 'revoked';
    rec.updatedAtMs = at;
    rec.dispatch = null;
    rec.closure = { state: 'revoked', by: 'owner', code: 'revoked', at: iso(at), reason: reason || null };
    this.#pushEvent('preview_revoked', rec, { reason: reason || undefined }, at);
    return this.#snapshot(rec, at);
  }

  revokeAll(details = {}) {
    if (!isPlainObject(details)) fail('capture/invalid-request', 'revokeAll details must be a plain object');
    assertKeys(details, ['reason'], 'revokeAll details');
    const reason = reasonFrom(details);
    const at = this.#nowMs();
    const revokedIds = [];
    for (const rec of this.#previews.values()) {
      if (CAPTURE_TERMINAL_STATES.includes(rec.state)) continue;
      if (this.#expireIfDue(rec, at)) continue;
      rec.state = 'revoked';
      rec.updatedAtMs = at;
      rec.dispatch = null;
      rec.closure = { state: 'revoked', by: 'owner', code: 'revoked', at: iso(at), reason: reason || null };
      this.#pushEvent('preview_revoked', rec, { reason: reason || undefined }, at);
      revokedIds.push(rec.previewId);
    }
    return { revokedIds, revokedAt: iso(at), reason: reason || null };
  }

  pruneExpired() {
    const at = this.#nowMs();
    const expiredIds = [];
    for (const rec of this.#previews.values()) {
      if (this.#expireIfDue(rec, at)) expiredIds.push(rec.previewId);
    }
    return { expiredIds, at: iso(at) };
  }

  // -- redacted audit trail -----------------------------------------------

  listEvents(filter = {}) {
    if (!isPlainObject(filter)) fail('capture/invalid-request', 'event filter must be a plain object');
    assertKeys(filter, ['previewId', 'type', 'afterSeq', 'limit'], 'event filter');
    let items = this.#events;
    if (filter.previewId !== undefined) {
      if (typeof filter.previewId !== 'string') fail('capture/invalid-request', 'event filter previewId must be a string');
      items = items.filter((event) => event.previewId === filter.previewId);
    }
    if (filter.type !== undefined) {
      if (typeof filter.type !== 'string') fail('capture/invalid-request', 'event filter type must be a string');
      items = items.filter((event) => event.type === filter.type);
    }
    if (filter.afterSeq !== undefined) {
      if (!Number.isSafeInteger(filter.afterSeq) || filter.afterSeq < 0) {
        fail('capture/invalid-request', 'event filter afterSeq must be a non-negative integer');
      }
      items = items.filter((event) => event.seq > filter.afterSeq);
    }
    let limit = this.#events.length;
    if (filter.limit !== undefined) {
      if (!Number.isSafeInteger(filter.limit) || filter.limit < 1 || filter.limit > this.#maxAuditEvents) {
        fail('capture/invalid-request', 'event filter limit is out of range');
      }
      limit = filter.limit;
    }
    return items.slice(-limit).map((event) => structuredClone(event));
  }

  // -- internals ----------------------------------------------------------

  #nowMs() {
    const raw = this.#now();
    const value = raw instanceof Date ? raw.getTime() : raw;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      fail('capture/invalid-clock', 'now() must return a valid Date or epoch milliseconds');
    }
    return Math.trunc(value);
  }

  #freshId(prefix) {
    let id;
    if (this.#idFactory) {
      id = this.#idFactory(prefix);
      if (typeof id !== 'string' || id.length === 0 || id.length > 80 || /[\u0000-\u001f\u007f]/.test(id)) {
        fail('capture/invalid-options', 'idFactory must return a short printable string');
      }
    } else {
      id = `${prefix}${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    }
    if (this.#previews.has(id) || this.#events.some((event) => event.detail && event.detail.dispatchId === id)) {
      fail('capture/id-conflict', 'idFactory returned a duplicate identifier');
    }
    return id;
  }

  #load(previewId) {
    if (typeof previewId !== 'string' || !this.#previews.has(previewId)) {
      fail('capture/not-found', 'no capture preview exists for that id');
    }
    return this.#previews.get(previewId);
  }

  #assertState(rec, allowed, operation) {
    if (!allowed.includes(rec.state)) {
      fail('capture/invalid-state', `cannot ${operation} a preview in state ${rec.state}`, {
        previewId: rec.previewId, state: rec.state,
      });
    }
  }

  #expireIfDue(rec, at) {
    if (CAPTURE_TERMINAL_STATES.includes(rec.state)) return false;
    if (at < rec.expiresAtMs) return false;
    rec.state = 'expired';
    rec.updatedAtMs = at;
    rec.dispatch = null;
    rec.closure = { state: 'expired', at: iso(at), code: 'preview-expired' };
    this.#pushEvent('preview_expired', rec, {}, at);
    return true;
  }

  #permissionSatisfied(rec) {
    if (!rec.permission.required) return true;
    return rec.permission.state === 'granted';
  }

  #rootsFor(workspaceId, action, operation) {
    let source = this.#workspaceRoots;
    if (typeof source === 'function') {
      try {
        source = source({ workspaceId, action, operation, kind: 'finder' });
      } catch {
        fail('capture/roots-unavailable', 'workspace root lookup failed');
      }
    } else if (isPlainObject(source)) {
      source = source[workspaceId];
    }
    if (source === undefined || source === null) {
      fail('capture/roots-unavailable', 'no workspace roots are configured for this workspace');
    }
    return normalizeRoots(source);
  }

  #originsFor(workspaceId, action, operation) {
    let source = this.#allowedOrigins;
    if (typeof source === 'function') {
      try {
        source = source({ workspaceId, action, operation, kind: 'screenshot' });
      } catch {
        fail('capture/origin-not-allowed', 'allowed origin lookup failed');
      }
    } else if (isPlainObject(source)) {
      source = source[workspaceId];
    }
    if (!Array.isArray(source)) {
      fail('capture/origin-not-allowed', 'no screenshot origins are allowed for this workspace');
    }
    return source.map((raw) => normalizeOrigin(raw));
  }

  #digest(rec) {
    const descriptor = CAPTURE_ACTION_CATALOG[rec.action];
    const basis = {
      policy: CAPTURE_POLICY_VERSION,
      action: rec.action,
      kind: rec.kind,
      label: descriptor.label,
      workspaceId: rec.workspaceId,
      resources: rec.resources,
      screenshot: rec.screenshot,
      destination: rec.destination,
      permission: {
        id: rec.permission.id,
        required: rec.permission.required,
        state: rec.permission.state,
      },
    };
    return createHash('sha256').update(JSON.stringify(canonicalize(basis))).digest('hex');
  }

  #authorizationPayload(rec, operation) {
    return {
      operation,
      previewId: rec.previewId,
      action: rec.action,
      kind: rec.kind,
      workspaceId: rec.workspaceId,
      digest: this.#digest(rec),
      resources: structuredClone(rec.resources),
      screenshot: structuredClone(rec.screenshot),
      destination: structuredClone(rec.destination),
      permission: {
        required: rec.permission.required,
        state: rec.permission.state,
        satisfied: this.#permissionSatisfied(rec),
      },
    };
  }

  #authorize(rec, operation) {
    const hook = this.#authorizeHook;
    if (typeof hook !== 'function') return { allowed: false, grantId: null };
    let result;
    try {
      result = hook(this.#authorizationPayload(rec, operation));
    } catch {
      return { allowed: false, grantId: null };
    }
    // A Promise or any other non-answer is not an allow: fail closed.
    if (result && typeof result.then === 'function') return { allowed: false, grantId: null };
    if (result === true) return { allowed: true, grantId: null };
    if (isPlainObject(result) && result.allowed === true) {
      let grantId = null;
      if (result.grantId !== undefined) {
        if (typeof result.grantId !== 'string' || result.grantId.length === 0
          || result.grantId.length > 200 || /[\u0000-\u001f\u007f]/.test(result.grantId)) {
          return { allowed: false, grantId: null };
        }
        grantId = result.grantId;
      }
      return { allowed: true, grantId };
    }
    return { allowed: false, grantId: null };
  }

  #revokeForAuthorization(rec, at, reason) {
    rec.state = 'revoked';
    rec.updatedAtMs = at;
    rec.dispatch = null;
    rec.closure = { state: 'revoked', by: 'authorization', code: 'capture/authorization-revoked', at: iso(at) };
    this.#pushEvent('authorization_revoked', rec, { operation: 'dispatch', reason }, at);
    throw new CapturePolicyError(
      'capture/authorization-revoked',
      'authorization was revoked before dispatch',
      { previewId: rec.previewId, reason },
    );
  }

  #pushEvent(type, rec, detail, at) {
    const event = {
      seq: ++this.#sequence,
      at: iso(at),
      type,
      previewId: rec ? rec.previewId : null,
      action: rec ? rec.action : null,
      kind: rec ? rec.kind : null,
      workspaceId: rec ? rec.workspaceId : null,
    };
    const clean = {};
    for (const [key, value] of Object.entries(detail || {})) {
      if (value === undefined || value === null) continue;
      if (typeof value === 'string') clean[key] = sanitizeReason(value);
      else if (typeof value === 'number' || typeof value === 'boolean') clean[key] = value;
    }
    if (Object.keys(clean).length > 0) event.detail = clean;
    this.#events.push(event);
    while (this.#events.length > this.#maxAuditEvents) this.#events.shift();
  }

  #snapshot(rec, at) {
    const descriptor = CAPTURE_ACTION_CATALOG[rec.action];
    const permission = {
      id: rec.permission.id,
      required: rec.permission.required,
      state: rec.permission.state,
      satisfied: this.#permissionSatisfied(rec),
      requestable: rec.permission.required && rec.permission.state === 'not-determined' && rec.state === 'previewed',
      requestedAt: rec.permission.requestedAtMs === null ? null : iso(rec.permission.requestedAtMs),
      resolvedAt: rec.permission.resolvedAtMs === null ? null : iso(rec.permission.resolvedAtMs),
    };
    const snapshot = {
      schema: CAPTURE_PREVIEW_SCHEMA,
      previewId: rec.previewId,
      state: rec.state,
      action: rec.action,
      kind: rec.kind,
      label: descriptor.label,
      description: descriptor.description,
      workspaceId: rec.workspaceId,
      createdAt: iso(rec.createdAtMs),
      updatedAt: iso(rec.updatedAtMs),
      expiresAt: iso(rec.expiresAtMs),
      previewDigest: this.#digest(rec),
      resources: structuredClone(rec.resources),
      screenshot: structuredClone(rec.screenshot),
      destination: structuredClone(rec.destination),
      permission,
      plan: {
        action: rec.action,
        label: descriptor.label,
        target: descriptor.target,
        summary: descriptor.description,
        sideEffects: [...descriptor.sideEffects],
        writesWorkspace: descriptor.writesWorkspace,
        requiresDestination: descriptor.requiresDestination,
        destination: structuredClone(rec.destination),
        selectedResourcesOnly: true,
        resourceCount: rec.resources.length,
        requiresExplicitConsent: true,
        backgroundCapture: false,
        clipboardPolling: false,
        permission: {
          id: permission.id,
          required: permission.required,
          state: permission.state,
          satisfied: permission.satisfied,
          requestable: permission.requestable,
        },
        previewTtlMs: rec.expiresAtMs - rec.createdAtMs,
        crop: rec.screenshot ? structuredClone(rec.screenshot.crop) : null,
        redactionCount: rec.screenshot ? rec.screenshot.redactions.length : 0,
      },
      authorization: rec.authorization === null ? null : {
        preview: rec.authorization.preview === null ? null : {
          checkedAt: iso(rec.authorization.preview.checkedAtMs),
          grantId: rec.authorization.preview.grantId,
        },
        dispatch: rec.authorization.dispatch === null ? null : {
          checkedAt: iso(rec.authorization.dispatch.checkedAtMs),
          grantId: rec.authorization.dispatch.grantId,
        },
      },
      consent: rec.consent === null ? null : {
        digest: rec.consent.digest,
        grantedAt: iso(rec.consent.consentedAtMs),
      },
      dispatch: rec.state === 'consented' && rec.dispatch !== null ? structuredClone(rec.dispatch) : null,
      outcome: rec.outcome === null ? null : structuredClone(rec.outcome),
      closed: rec.closure === null ? null : structuredClone(rec.closure),
    };
    return snapshot;
  }
}

// Normalize the screenshot fields shared by `begin`. Kept out of the class so
// the validation is independently inspectable; all results are plain data.
function normalizeScreenshot(request) {
  const image = normalizeImage(request.image);
  const origin = normalizeOrigin(request.origin);
  const crop = normalizeCrop(request.crop, image);
  const redactions = normalizeRedactions(request.redactions, crop);
  return { image, origin, crop, redactions };
}

function normalizeScreenshotPermission(permission) {
  if (permission === undefined) return 'not-determined';
  if (typeof permission !== 'string' || !CAPTURE_PERMISSION_STATES.includes(permission)) {
    fail('capture/invalid-request', `permission must be one of: ${CAPTURE_PERMISSION_STATES.join(', ')}`);
  }
  return permission;
}

export function createCapturePolicy(options = {}) {
  return new CapturePolicy(options);
}
