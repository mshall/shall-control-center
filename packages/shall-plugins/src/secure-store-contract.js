// shall-plugins / V6.5 §6 — injected secure credential storage contract.
//
// The connection lifecycle never persists a credential in a connection record,
// audit event, log line or error. It hands a JSON credential bundle to an
// injected secure store (OS keychain / native backend) through this small
// contract and addresses it by an opaque connection id.
//
// Backend contract (all methods async; value is a UTF-8 JSON string or bytes):
//   store.get(key)            -> string | Uint8Array | null
//   store.set(key, value)     -> void
//   store.delete(key)         -> void
//
// A native adapter (macOS Keychain, Windows Credential Manager, libsecret, a
// hardware-backed vault, …) implements those three methods. `backend` is an
// optional descriptive label, never a credential. This module ships a
// process-memory reference implementation for tests / explicit non-persistent
// use only: it never writes to disk.

export const SECURE_STORE_CONTRACT_VERSION = '1.0.0';
export const SECURE_STORE_METHODS = Object.freeze(['get', 'set', 'delete']);
export const SECURE_STORE_NAMESPACE = 'shall.plugins.connections';
export const SECURE_STORE_DEFAULT_MAX_BYTES = 32 * 1024;

export const SECURE_STORE_ERROR_CODES = Object.freeze({
  INVALID_STORE: 'invalid_store',
  INVALID_REQUEST: 'invalid_request',
  SECRET_TOO_LARGE: 'secret_too_large',
  STORE_FAILED: 'store_failed',
  CORRUPT_SECRET: 'corrupt_secret',
});

/** Typed error. Messages never echo backend errors or stored values. */
export class SecureStoreError extends Error {
  constructor(code, message, { details = null } = {}) {
    super(String(message ?? code));
    this.name = 'SecureStoreError';
    this.code = code;
    this.details = details;
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function methodErrors(holder, methods) {
  const errors = [];
  if (!holder || (typeof holder !== 'object' && typeof holder !== 'function')) {
    return ['must be an object with async methods'];
  }
  for (const method of methods) {
    if (typeof holder[method] !== 'function') errors.push(`missing async method ${method}()`);
  }
  return errors;
}

/** Non-throwing shape check for a credential store backend. */
export function validateCredentialStore(store) {
  const errors = methodErrors(store, SECURE_STORE_METHODS);
  if (errors.length) return { ok: false, errors };
  return { ok: true, errors: [], backend: typeof store.backend === 'string' ? store.backend : 'unspecified' };
}

/** Throwing shape check: a store without get/set/delete cannot receive secrets. */
export function assertCredentialStore(store) {
  const result = validateCredentialStore(store);
  if (!result.ok) {
    throw new SecureStoreError(SECURE_STORE_ERROR_CODES.INVALID_STORE, `Secure credential store is invalid: ${result.errors.join('; ')}.`);
  }
  return store;
}

/** Non-throwing shape check for the vault the lifecycle accepts. */
export function validateCredentialVault(vault) {
  const errors = methodErrors(vault, ['putSecret', 'getSecret', 'removeSecret', 'hasSecret']);
  if (errors.length) return { ok: false, errors };
  return { ok: true, errors: [] };
}

export function assertCredentialVault(vault) {
  const result = validateCredentialVault(vault);
  if (!result.ok) {
    throw new SecureStoreError(SECURE_STORE_ERROR_CODES.INVALID_STORE, `Secure credential vault is invalid: ${result.errors.join('; ')}.`);
  }
  return vault;
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/;
const NAMESPACE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,80}$/;

/** Stable key for a connection's opaque credential bundle (never the token itself). */
export function credentialStoreKey(connectionId, { namespace = SECURE_STORE_NAMESPACE } = {}) {
  if (typeof connectionId !== 'string' || !IDENTIFIER.test(connectionId)) {
    throw new SecureStoreError(SECURE_STORE_ERROR_CODES.INVALID_REQUEST, 'connectionId must be a 3–128 character identifier (letters, digits, . _ : -).');
  }
  if (typeof namespace !== 'string' || !NAMESPACE.test(namespace)) {
    throw new SecureStoreError(SECURE_STORE_ERROR_CODES.INVALID_REQUEST, 'namespace must be a short identifier of letters, digits, . _ - (no spaces).');
  }
  return `${namespace}.v1.${connectionId}`;
}

function serializedSecret(secret, maxSecretBytes) {
  if (!isObject(secret)) {
    throw new SecureStoreError(SECURE_STORE_ERROR_CODES.INVALID_REQUEST, 'A credential bundle must be a plain JSON object.');
  }
  let json;
  try {
    json = JSON.stringify(secret);
  } catch {
    throw new SecureStoreError(SECURE_STORE_ERROR_CODES.INVALID_REQUEST, 'A credential bundle must be JSON-serialisable (no cycles, functions or BigInt).');
  }
  if (typeof json !== 'string' || json === '{}') {
    throw new SecureStoreError(SECURE_STORE_ERROR_CODES.INVALID_REQUEST, 'A credential bundle must contain at least one field.');
  }
  if (Buffer.byteLength(json, 'utf8') > maxSecretBytes) {
    throw new SecureStoreError(SECURE_STORE_ERROR_CODES.SECRET_TOO_LARGE, `Credential bundle exceeds the configured ${maxSecretBytes}-byte limit.`);
  }
  return json;
}

function decodeStored(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') return raw;
  if (raw instanceof Uint8Array) return Buffer.from(raw).toString('utf8');
  if (raw instanceof ArrayBuffer) return Buffer.from(new Uint8Array(raw)).toString('utf8');
  return undefined;
}

/**
 * Wrap an injected secure backend with JSON envelope handling and a fixed key
 * namespace. The vault never logs, never returns the backend's error message
 * (which could quote a value) and never writes a credential anywhere by itself.
 */
export function createCredentialVault({
  store,
  namespace = SECURE_STORE_NAMESPACE,
  maxSecretBytes = SECURE_STORE_DEFAULT_MAX_BYTES,
} = {}) {
  assertCredentialStore(store);
  if (typeof namespace !== 'string' || !NAMESPACE.test(namespace)) {
    throw new SecureStoreError(SECURE_STORE_ERROR_CODES.INVALID_REQUEST, 'Vault namespace must be a short identifier of letters, digits, . _ - (no spaces).');
  }
  if (!Number.isInteger(maxSecretBytes) || maxSecretBytes < 256 || maxSecretBytes > 1024 * 1024) {
    throw new SecureStoreError(SECURE_STORE_ERROR_CODES.INVALID_REQUEST, 'maxSecretBytes must be an integer between 256 and 1048576.');
  }
  const backendLabel = typeof store.backend === 'string' && store.backend ? store.backend : 'unspecified';

  async function putSecret(connectionId, secret) {
    const key = credentialStoreKey(connectionId, { namespace });
    const json = serializedSecret(secret, maxSecretBytes);
    try {
      await store.set(key, json);
    } catch {
      throw new SecureStoreError(SECURE_STORE_ERROR_CODES.STORE_FAILED, `The secure credential store failed to store the credential for "${connectionId}".`);
    }
    return { stored: true, key };
  }

  async function getSecret(connectionId) {
    const key = credentialStoreKey(connectionId, { namespace });
    let raw;
    try {
      raw = await store.get(key);
    } catch {
      throw new SecureStoreError(SECURE_STORE_ERROR_CODES.STORE_FAILED, `The secure credential store failed to read the credential for "${connectionId}".`);
    }
    if (raw == null) return null;
    const json = decodeStored(raw);
    if (json === undefined) {
      throw new SecureStoreError(SECURE_STORE_ERROR_CODES.CORRUPT_SECRET, `The secure credential store returned an unsupported value type for "${connectionId}".`);
    }
    let parsed;
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new SecureStoreError(SECURE_STORE_ERROR_CODES.CORRUPT_SECRET, `The stored credential envelope for "${connectionId}" is not valid JSON.`);
    }
    if (!isObject(parsed)) {
      throw new SecureStoreError(SECURE_STORE_ERROR_CODES.CORRUPT_SECRET, `The stored credential envelope for "${connectionId}" must be a JSON object.`);
    }
    return parsed;
  }

  async function removeSecret(connectionId) {
    const key = credentialStoreKey(connectionId, { namespace });
    try {
      await store.delete(key);
    } catch {
      throw new SecureStoreError(SECURE_STORE_ERROR_CODES.STORE_FAILED, `The secure credential store failed to remove the credential for "${connectionId}".`);
    }
    return true;
  }

  async function hasSecret(connectionId) {
    const key = credentialStoreKey(connectionId, { namespace });
    try {
      const raw = await store.get(key);
      return raw != null;
    } catch {
      throw new SecureStoreError(SECURE_STORE_ERROR_CODES.STORE_FAILED, `The secure credential store failed to read the credential for "${connectionId}".`);
    }
  }

  return Object.freeze({
    contractVersion: SECURE_STORE_CONTRACT_VERSION,
    namespace,
    backend: backendLabel,
    describe() {
      return Object.freeze({
        contractVersion: SECURE_STORE_CONTRACT_VERSION,
        namespace,
        backend: backendLabel,
        maxSecretBytes,
        methods: ['putSecret', 'getSecret', 'removeSecret', 'hasSecret'],
      });
    },
    putSecret,
    getSecret,
    removeSecret,
    hasSecret,
  });
}

/**
 * Process-memory reference backend. It is explicit about not being durable:
 * it exists for tests and for hosts that deliberately accept non-persistent
 * credentials. Nothing is written to disk.
 */
export function createMemoryCredentialStore() {
  const entries = new Map();
  const store = {
    backend: 'memory-reference',
    persistent: false,
    async get(key) {
      if (!entries.has(key)) return null;
      return entries.get(key);
    },
    async set(key, value) {
      entries.set(String(key), typeof value === 'string' ? value : Buffer.from(value).toString('utf8'));
    },
    async delete(key) {
      entries.delete(String(key));
    },
    keys() {
      return [...entries.keys()];
    },
    clear() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
  };
  return store;
}
