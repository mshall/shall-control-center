// V6.5 §6.4 — macOS Keychain-backed secure credential vault.
//
// This is the native backend behind the injected secure-store contract in
// packages/shall-plugins/src/secure-store-contract.js. It exposes both:
//
//   createMacosKeychainStore()  -> { get(key), set(key, value), delete(key) }
//   createMacosKeychainVault()  -> { putSecret, getSecret, removeSecret, hasSecret, describe }
//
// Keychain item layout (generic password item):
//
//   legacy (no `channel` option):
//     service = `${servicePrefix}.${escaped(userKey)}.${escaped(providerId)}`
//   channel-scoped (`channel` option supplied):
//     service = `${servicePrefix}.${escaped(channel)}.${escaped(userKey)}.${escaped(providerId)}`
//   account = the vault key `${namespace}.v1.${connectionId}`
//
// so an item is namespaced by channel/profile, user, provider and connection.
// Two channels, users or providers can never read each other's credential even
// when a connectionId repeats. Identifier components are validated (no
// whitespace, control characters or path separators); dots inside a component
// are escaped so the service string cannot be ambiguous ("a.b" + "c" != "a" +
// "b.c"). The optional channel component is provided by the runtime's channel
// wiring (Stable `shall-control-center` vs Development
// `shall-control-center-dev`). Direct callers that omit it keep the legacy
// 3-component service so existing createMacosKeychainVault tests/embedders do
// not change behaviour; app.js always supplies the resolved channel.
//
// Secret handling:
//   * Secret material is written to the helper's stdin and read back from its
//     stdout as base64. It is NEVER placed in argv, environment variables, files
//     or log messages. Unit tests use an injectable runner to assert that.
//   * Service/account names (not secrets) are passed as helper argv.
//   * The helper itself is a small Swift program using the Security framework
//     (SecItemAdd/SecItemUpdate/SecItemCopyMatching/SecItemDelete). It is
//     compiled once with swiftc into a private per-user temp cache dir and
//     invoked directly (no shell). Only this module's helper talks to the
//     Security API, so the Keychain ACL the item is created with (the helper
//     binary) is the same application that later reads/updates/deletes it.
//   * `/usr/bin/security` is not used for item writes because its CLI only
//     accepts the password prompt on the default keychain; `-w <password>` would
//     expose the secret in argv. The test fixture uses `/usr/bin/security` only
//     for the disposable keychain (create/unlock/delete) where the password is
//     an ephemeral random value for a temp file that is removed afterwards.
//
// `keychainPath` scopes EVERY operation to one keychain (kSecUseKeychain on add,
// kSecMatchSearchList on read/update/delete). Tests always pass an explicit
// disposable path under the OS temp directory and never touch the login or
// default keychain. Omitting `keychainPath` is the production mode: the user's
// default keychain search list is used.

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  SECURE_STORE_NAMESPACE,
  createCredentialVault,
  credentialStoreKey,
} from '../packages/shall-plugins/src/secure-store-contract.js';

export const KEYCHAIN_BACKEND = 'macos-keychain';
export const KEYCHAIN_SERVICE_PREFIX = 'com.shall.controlcenter.credentials';
export const KEYCHAIN_DEFAULT_TIMEOUT_MS = 15_000;
export const KEYCHAIN_COMPILE_TIMEOUT_MS = 120_000;

export const KEYCHAIN_ERROR_CODES = Object.freeze({
  INVALID_REQUEST: 'invalid_request',
  KEYCHAIN_UNAVAILABLE: 'keychain_unavailable',
  KEYCHAIN_DENIED: 'keychain_denied',
  KEYCHAIN_NOT_FOUND: 'keychain_not_found',
  KEYCHAIN_FAILED: 'keychain_failed',
  KEYCHAIN_TIMEOUT: 'keychain_timeout',
});

/** Error raised by the macOS Keychain store. Messages never contain a secret. */
export class KeychainVaultError extends Error {
  constructor(code, message, { status = null, operation = null } = {}) {
    super(String(message ?? code));
    this.name = 'KeychainVaultError';
    this.code = code;
    this.status = status;
    this.operation = operation;
  }
}

const USER_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,63}$/;
const PROVIDER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const CHANNEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SERVICE_PREFIX_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,80}$/;
const NAMESPACE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{1,80}$/;
// Same shape as secure-store-contract's credentialStoreKey(connectionId).
const CONNECTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/;
// A store key is `${namespace}.v1.${connectionId}` (namespace <= 80, id <= 128),
// so allow the full combined length here. Never whitespace or control chars.
const STORE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,254}$/;

/**
 * Non-throwing validation of the names that make up a Keychain item identity.
 * `connectionId` is optional: pass it to also validate a vault item key.
 */
export function validateKeychainNames(names = {}) {
  const errors = [];
  if (!names || typeof names !== 'object' || Array.isArray(names)) {
    return { ok: false, errors: ['names must be an object'] };
  }
  const {
    userKey,
    providerId,
    channel,
    servicePrefix = KEYCHAIN_SERVICE_PREFIX,
    namespace = SECURE_STORE_NAMESPACE,
    connectionId,
  } = names;
  if (typeof userKey !== 'string' || !USER_KEY_PATTERN.test(userKey)) {
    errors.push('userKey must be 1-64 characters: letters, digits, . _ @ + - (starting with a letter or digit).');
  }
  if (typeof providerId !== 'string' || !PROVIDER_ID_PATTERN.test(providerId)) {
    errors.push('providerId must be 1-40 characters: letters, digits, . _ - (starting with a letter or digit).');
  }
  if (channel !== undefined && channel !== null && (typeof channel !== 'string' || !CHANNEL_ID_PATTERN.test(channel))) {
    errors.push('channel must be 1-64 characters: letters, digits, . _ - (starting with a letter or digit) when provided.');
  }
  if (typeof servicePrefix !== 'string' || !SERVICE_PREFIX_PATTERN.test(servicePrefix)) {
    errors.push('servicePrefix must be 3-81 characters: letters, digits, . _ - (starting with a letter or digit).');
  }
  if (typeof namespace !== 'string' || !NAMESPACE_PATTERN.test(namespace)) {
    errors.push('namespace must be 2-81 characters: letters, digits, . _ - (starting with a letter or digit).');
  }
  if (connectionId !== undefined && (typeof connectionId !== 'string' || !CONNECTION_ID_PATTERN.test(connectionId))) {
    errors.push('connectionId must be 3-128 characters: letters, digits, . _ : - (starting with a letter or digit).');
  }
  return errors.length ? { ok: false, errors } : { ok: true, errors: [] };
}

function invalidRequest(message, options = {}) {
  return new KeychainVaultError(KEYCHAIN_ERROR_CODES.INVALID_REQUEST, message, options);
}

function assertKeychainNames(names) {
  const result = validateKeychainNames(names);
  if (!result.ok) throw invalidRequest(`Invalid macOS Keychain name: ${result.errors.join(' ')}`);
}

function escapedComponent(value) {
  // `.` is the service separator, so escape it inside a component. The
  // identifier patterns above do not allow `%`, so this is unambiguous.
  return value.replaceAll('.', '%2E');
}

function buildServiceName({ userKey, providerId, servicePrefix, channel = null }) {
  if (channel === null || channel === undefined) {
    return `${servicePrefix}.${escapedComponent(userKey)}.${escapedComponent(providerId)}`;
  }
  return `${servicePrefix}.${escapedComponent(channel)}.${escapedComponent(userKey)}.${escapedComponent(providerId)}`;
}

/**
 * The exact (service, account) pair an item for this scope gets. `account` is
 * the credential-store key (namespace + version + connectionId), so callers
 * can audit or remove entries with the Keychain Access app.
 */
export function keychainItemNames({
  userKey,
  providerId,
  connectionId,
  channel = null,
  servicePrefix = KEYCHAIN_SERVICE_PREFIX,
  namespace = SECURE_STORE_NAMESPACE,
} = {}) {
  assertKeychainNames({ userKey, providerId, channel, servicePrefix, namespace, connectionId });
  let account;
  try {
    account = credentialStoreKey(connectionId, { namespace });
  } catch {
    throw invalidRequest('connectionId/namespace are not valid for a secure-store key.');
  }
  return Object.freeze({
    service: buildServiceName({ userKey, providerId, servicePrefix, channel }),
    account,
  });
}

function assertStoreKey(key) {
  if (typeof key !== 'string' || !STORE_KEY_PATTERN.test(key)) {
    throw invalidRequest('Keychain store key must be 3-255 characters: letters, digits, . _ : - (starting with a letter or digit).');
  }
}

function assertExplicitKeychainPath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 1024 || path.includes('\0') || /[\r\n]/.test(path) || !isAbsolute(path)) {
    throw invalidRequest('keychainPath must be an absolute path to a keychain file (or omitted for the default keychain).');
  }
}

/** Map an OSStatus returned by the Security framework to a stable outcome. */
export function mapKeychainStatus(status) {
  const code = Number(status);
  if (code === 0) return 'ok';
  switch (code) {
    case -25300: // errSecItemNotFound
      return 'not_found';
    case -25293: // errSecAuthFailed
    case -25308: // errSecInteractionNotAllowed (locked keychain / prompt suppressed)
    case -128: // errSecUserCanceled
      return 'denied';
    case -25291: // errSecNotAvailable
    case -25294: // errSecNoSuchKeychain
    case -25295: // errSecInvalidKeychain
    case -4: // errSecUnimplemented
      return 'unavailable';
    case -50: // errSecParam
      return 'invalid_request';
    default:
      return 'failed';
  }
}

function statusError(status, operation) {
  const kind = mapKeychainStatus(status);
  const options = { status, operation };
  switch (kind) {
    case 'not_found':
      return new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_NOT_FOUND, `macOS Keychain item was not found during ${operation} (status ${status}).`, options);
    case 'denied':
      return new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_DENIED, `macOS Keychain denied ${operation} (status ${status}). Unlock the keychain or allow access, then retry.`, options);
    case 'unavailable':
      return new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_UNAVAILABLE, `macOS Keychain is not available for ${operation} (status ${status}).`, options);
    case 'invalid_request':
      return invalidRequest(`macOS Keychain rejected the ${operation} request parameters (status ${status}).`, options);
    default:
      return new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_FAILED, `macOS Keychain ${operation} failed (status ${status}).`, options);
  }
}

// --------------------------------------------------------------------------
// Swift helper (Security framework). It prints one JSON line on stdout and
// never prints the secret except base64-encoded in the `get` response. All
// error output is a numeric OSStatus; the Node side owns human messages.
// --------------------------------------------------------------------------
const KEYCHAIN_HELPER_SOURCE = String.raw`import Foundation
import Security

func emit(_ obj: [String: Any]) -> Never {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
       let text = String(data: data, encoding: .utf8) {
        FileHandle.standardOutput.write(Data((text + "\n").utf8))
    }
    exit(0)
}

func fail(_ status: OSStatus) -> Never {
    emit(["ok": false, "status": Int(status)])
}

let argv = CommandLine.arguments
if argv.count != 5 { fail(errSecParam) }
let operation = argv[1]
let service = argv[2]
let account = argv[3]
let keychainPath = argv[4]
if service.isEmpty || account.isEmpty { fail(errSecParam) }

var keychain: SecKeychain? = nil
if !keychainPath.isEmpty {
    let openStatus = SecKeychainOpen(keychainPath, &keychain)
    if openStatus != errSecSuccess || keychain == nil { fail(openStatus) }
    // SecKeychainOpen succeeds even for a path that is not a keychain; without
    // this check SecItemAdd would silently fall back to the login keychain.
    var keychainStatus: SecKeychainStatus = 0
    let statusResult = SecKeychainGetStatus(keychain!, &keychainStatus)
    if statusResult != errSecSuccess { fail(statusResult) }
}

var query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: account,
]
if let kc = keychain {
    query[kSecMatchSearchList as String] = [kc] as CFArray
}

switch operation {
case "get":
    var lookup = query
    lookup[kSecReturnData as String] = true
    lookup[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(lookup as CFDictionary, &result)
    if status == errSecItemNotFound { emit(["ok": true, "found": false]) }
    if status != errSecSuccess { fail(status) }
    guard let data = result as? Data else { fail(errSecInternalError) }
    emit(["ok": true, "found": true, "valueBase64": data.base64EncodedString()])

case "set":
    let secret = FileHandle.standardInput.readDataToEndOfFile()
    let attributes: [String: Any] = [kSecValueData as String: secret]
    var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
        var added = query
        added[kSecValueData as String] = secret
        if let kc = keychain { added[kSecUseKeychain as String] = kc }
        status = SecItemAdd(added as CFDictionary, nil)
        if status == errSecDuplicateItem {
            status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        }
    }
    if status != errSecSuccess { fail(status) }
    emit(["ok": true])

case "delete":
    let status = SecItemDelete(query as CFDictionary)
    if status == errSecItemNotFound { emit(["ok": true, "deleted": false]) }
    if status != errSecSuccess { fail(status) }
    emit(["ok": true, "deleted": true])

default:
    fail(errSecParam)
}
`;

function isExecutableFile(path) {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveSwiftc(explicit) {
  if (typeof explicit === 'string' && explicit.length > 0) return explicit;
  if (process.platform !== 'darwin') return null;
  if (existsSync('/usr/bin/swiftc')) return '/usr/bin/swiftc';
  try {
    const found = spawnSync('/usr/bin/xcrun', ['--find', 'swiftc'], { encoding: 'utf8', timeout: 10_000 });
    if (found.status === 0 && found.stdout.trim()) return found.stdout.trim();
  } catch {
    // fall through: unavailable
  }
  return null;
}

/**
 * Spawn without a shell and capture bounded stdout/stderr. Resolves (never
 * rejects) with { status, signal, timedOut, stdout, stderr, error? }.
 */
function spawnCapture(command, args, { input = null, timeoutMs = KEYCHAIN_DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    } catch (error) {
      resolve({ status: null, signal: null, timedOut: false, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), error });
      return;
    }
    const out = [];
    const err = [];
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    let timedOut = false;
    const MAX_OUT = 2 * 1024 * 1024;
    const MAX_ERR = 64 * 1024;
    const finish = (extra = {}) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        status: null,
        signal: null,
        timedOut,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err),
        ...extra,
      });
    };
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
        }, timeoutMs)
      : null;
    child.stdout.on('data', (chunk) => {
      if (outBytes < MAX_OUT) {
        out.push(chunk);
        outBytes += chunk.length;
      }
    });
    child.stderr.on('data', (chunk) => {
      if (errBytes < MAX_ERR) {
        err.push(chunk);
        errBytes += chunk.length;
      }
    });
    child.on('error', (error) => finish({ error }));
    child.on('close', (status, signal) => finish({ status, signal }));
    child.stdin.on('error', () => { /* EPIPE after an early exit is not fatal here */ });
    if (input == null) child.stdin.end();
    else child.stdin.end(Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8'));
  });
}

function helperCachePaths(cacheDir) {
  const hash = createHash('sha256').update(KEYCHAIN_HELPER_SOURCE).digest('hex').slice(0, 16);
  const dir = cacheDir || join(tmpdir(), 'shall-keychain-vault-helper');
  return { dir, binaryPath: join(dir, `keychain-helper-${hash}`) };
}

async function ensureHelperBinary({ swiftcPath, cacheDir }) {
  const { dir, binaryPath } = helperCachePaths(cacheDir);
  if (isExecutableFile(binaryPath)) return binaryPath;
  const compiler = resolveSwiftc(swiftcPath);
  if (!compiler) {
    throw new KeychainVaultError(
      KEYCHAIN_ERROR_CODES.KEYCHAIN_UNAVAILABLE,
      'macOS Keychain helper cannot be built: swiftc was not found. Install Xcode Command Line Tools (or pass swiftcPath) and retry.',
    );
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const nonce = `${process.pid}-${randomBytes(6).toString('hex')}`;
  const sourcePath = join(dir, `keychain-helper-${nonce}.swift`);
  const tmpBinary = join(dir, `keychain-helper-${nonce}.bin`);
  writeFileSync(sourcePath, KEYCHAIN_HELPER_SOURCE, { mode: 0o600 });
  try {
    const built = await spawnCapture(compiler, ['-O', '-o', tmpBinary, sourcePath], { timeoutMs: KEYCHAIN_COMPILE_TIMEOUT_MS });
    if (built.timedOut) {
      throw new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_TIMEOUT, 'Building the macOS Keychain helper with swiftc timed out.');
    }
    if (built.status !== 0 || !isExecutableFile(tmpBinary)) {
      throw new KeychainVaultError(
        KEYCHAIN_ERROR_CODES.KEYCHAIN_UNAVAILABLE,
        'macOS Keychain helper could not be built with swiftc. Install Xcode Command Line Tools (or pass swiftcPath) and retry.',
      );
    }
    chmodSync(tmpBinary, 0o700);
    try {
      renameSync(tmpBinary, binaryPath);
    } catch {
      // Another process may have installed the same build concurrently.
      if (!isExecutableFile(binaryPath)) {
        throw new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_UNAVAILABLE, 'macOS Keychain helper could not be installed in its cache directory.');
      }
    }
    return binaryPath;
  } finally {
    try { rmSync(sourcePath, { force: true }); } catch { /* best effort */ }
    try { rmSync(tmpBinary, { force: true }); } catch { /* best effort */ }
  }
}

function interpretHelperResult(result, operation) {
  if (result && result.timedOut) {
    throw new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_TIMEOUT, `macOS Keychain ${operation} timed out.`, { operation });
  }
  const stdout = Buffer.isBuffer(result?.stdout) ? result.stdout.toString('utf8') : String(result?.stdout ?? '');
  let parsed = null;
  if (stdout.length > 0) {
    try { parsed = JSON.parse(stdout.trim()); } catch { parsed = null; }
  }
  if (parsed && typeof parsed === 'object') {
    if (parsed.ok === true) return parsed;
    if (parsed.ok === false && Number.isInteger(parsed.status)) throw statusError(parsed.status, operation);
  }
  // Deliberately never include stdout/stderr text: a helper failure must not be
  // able to echo a secret into an error message.
  const exit = result?.status ?? 'none';
  throw new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_FAILED, `macOS Keychain helper failed during ${operation} (exit ${exit}).`, { operation });
}

function valueToBytes(value) {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value));
  throw invalidRequest('Keychain store value must be a string or bytes.');
}

/**
 * Create a {get,set,delete} secure-store backend backed by macOS Keychain
 * generic-password items, namespaced per (userKey, providerId) via the item
 * service and per vault key via the item account.
 *
 * Options:
 *   userKey, providerId    required scope (validated)
 *   channel                optional channel/profile namespace component
 *                          (`shall-control-center` or `shall-control-center-dev`)
 *                          inserted before user/provider in the item service.
 *                          Omitted/null keeps the legacy service name.
 *   namespace              vault namespace (default 'shall.plugins.connections')
 *   servicePrefix          reverse-DNS service prefix
 *   keychainPath           absolute path to one keychain file; all reads and
 *                          writes are restricted to it. Omit in production to
 *                          use the user's default keychain.
 *   timeoutMs              helper/process timeout (default 15s)
 *   runHelper              injectable async runner for unit tests:
 *                          ({operation, service, account, keychainPath, stdin})
 *                          -> {status, stdout, stderr, timedOut?}
 *   helperPath             use a prebuilt helper binary instead of compiling
 *   cacheDir, swiftcPath   override helper compile cache / compiler (tests)
 */
export function createMacosKeychainStore({
  userKey,
  providerId,
  channel = null,
  namespace = SECURE_STORE_NAMESPACE,
  servicePrefix = KEYCHAIN_SERVICE_PREFIX,
  keychainPath = null,
  timeoutMs = KEYCHAIN_DEFAULT_TIMEOUT_MS,
  runHelper = null,
  helperPath = null,
  cacheDir = null,
  swiftcPath = null,
  platform = process.platform,
} = {}) {
  assertKeychainNames({ userKey, providerId, channel, servicePrefix, namespace });
  if (keychainPath !== null) assertExplicitKeychainPath(keychainPath);
  if (runHelper !== null && typeof runHelper !== 'function') throw invalidRequest('runHelper must be an async function when provided.');
  if (helperPath !== null && (typeof helperPath !== 'string' || helperPath.length === 0)) throw invalidRequest('helperPath must be a non-empty string when provided.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 600_000) throw invalidRequest('timeoutMs must be an integer between 500 and 600000.');
  if (cacheDir !== null && (typeof cacheDir !== 'string' || cacheDir.length === 0)) throw invalidRequest('cacheDir must be a non-empty string when provided.');

  const service = buildServiceName({ userKey, providerId, servicePrefix, channel });
  let helperPromise = null;

  const helper = () => {
    if (helperPath) return Promise.resolve(helperPath);
    if (!helperPromise) {
      helperPromise = ensureHelperBinary({ swiftcPath, cacheDir }).catch((error) => {
        helperPromise = null;
        throw error;
      });
    }
    return helperPromise;
  };

  async function invoke(operation, account, stdin = null) {
    if (runHelper) return runHelper({ operation, service, account, keychainPath, stdin });
    if (platform !== 'darwin') {
      throw new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_UNAVAILABLE, 'macOS Keychain is only available on macOS.');
    }
    if (keychainPath !== null) {
      // Fail closed before spawning: an explicit path must be an existing
      // regular file. (The helper also calls SecKeychainGetStatus, because
      // SecKeychainOpen alone succeeds for paths that are not keychains.)
      let existing = false;
      try { existing = statSync(keychainPath).isFile(); } catch { existing = false; }
      if (!existing) {
        throw new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_UNAVAILABLE, 'The keychain file at keychainPath does not exist or is not a regular file.');
      }
    }
    const binary = await helper();
    return spawnCapture(binary, [operation, service, account, keychainPath ?? ''], { input: stdin, timeoutMs });
  }

  async function get(key) {
    assertStoreKey(key);
    let result;
    try {
      result = interpretHelperResult(await invoke('get', key), 'get');
    } catch (error) {
      if (error instanceof KeychainVaultError && error.code === KEYCHAIN_ERROR_CODES.KEYCHAIN_NOT_FOUND) return null;
      throw error;
    }
    if (result.found === true && typeof result.valueBase64 === 'string') {
      return Buffer.from(result.valueBase64, 'base64').toString('utf8');
    }
    if (result.found === false) return null;
    throw new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_FAILED, 'macOS Keychain helper returned an unexpected get response.', { operation: 'get' });
  }

  async function set(key, value) {
    assertStoreKey(key);
    const bytes = valueToBytes(value);
    const result = interpretHelperResult(await invoke('set', key, bytes), 'set');
    if (result.ok !== true) {
      throw new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_FAILED, 'macOS Keychain helper returned an unexpected set response.', { operation: 'set' });
    }
  }

  async function remove(key) {
    assertStoreKey(key);
    try {
      const result = interpretHelperResult(await invoke('delete', key), 'delete');
      if (result.ok !== true) {
        throw new KeychainVaultError(KEYCHAIN_ERROR_CODES.KEYCHAIN_FAILED, 'macOS Keychain helper returned an unexpected delete response.', { operation: 'delete' });
      }
    } catch (error) {
      // Deleting a missing credential is idempotent for the vault contract.
      if (error instanceof KeychainVaultError && error.code === KEYCHAIN_ERROR_CODES.KEYCHAIN_NOT_FOUND) return;
      throw error;
    }
  }

  return Object.freeze({
    backend: KEYCHAIN_BACKEND,
    persistent: true,
    service,
    channel: channel ?? null,
    namespace,
    async get(key) { return get(key); },
    async set(key, value) { return set(key, value); },
    async delete(key) { return remove(key); },
    describe() {
      return Object.freeze({
        backend: KEYCHAIN_BACKEND,
        persistent: true,
        service,
        channel: channel ?? null,
        namespace,
        keychain: keychainPath === null ? 'default' : 'explicit',
        keychainPath,
        timeoutMs,
        helper: runHelper ? 'injected' : helperPath ? 'prebuilt' : 'compiled-swift',
        methods: ['get', 'set', 'delete'],
      });
    },
  });
}

/**
 * Create the connection-lifecycle vault contract ({putSecret,getSecret,
 * removeSecret,hasSecret,describe}) on top of the macOS Keychain store. JSON
 * envelope validation, size limits, envelope corruption handling and backend
 * error redaction are inherited from createCredentialVault().
 *
 * Example:
 *   const vault = createMacosKeychainVault({ userKey, providerId });
 *   const lifecycle = createConnectionLifecycle({ flows, vault, verifyAuthorization });
 */
export function createMacosKeychainVault({
  userKey,
  providerId,
  channel = null,
  namespace = SECURE_STORE_NAMESPACE,
  maxSecretBytes,
  servicePrefix = KEYCHAIN_SERVICE_PREFIX,
  keychainPath = null,
  timeoutMs = KEYCHAIN_DEFAULT_TIMEOUT_MS,
  runHelper = null,
  helperPath = null,
  cacheDir = null,
  swiftcPath = null,
  platform = process.platform,
} = {}) {
  const store = createMacosKeychainStore({
    userKey,
    providerId,
    channel,
    namespace,
    servicePrefix,
    keychainPath,
    timeoutMs,
    runHelper,
    helperPath,
    cacheDir,
    swiftcPath,
    platform,
  });
  const vault = createCredentialVault({
    store,
    namespace,
    ...(maxSecretBytes === undefined ? {} : { maxSecretBytes }),
  });
  const describe = () => Object.freeze({
    ...vault.describe(),
    persistent: true,
    service: store.service,
    channel: channel ?? null,
    keychain: keychainPath === null ? 'default' : 'explicit',
    keychainPath,
  });
  return Object.freeze({
    ...vault,
    service: store.service,
    channel: channel ?? null,
    describe,
  });
}
