// shall-plugins / V6.5 — credential-gated HTTP adapter runtime for 33 SaaS/cloud
// integrations (plus the shared SigV4 signer used by the AWS adapter).
//
// HONESTY CONTRACT
//   * Without a credential, execute() returns configuration_required and makes
//     NO network request.
//   * With a credential, execute() performs a genuine request built from the
//     provider spec (saas-providers.js) using the injected fetch or global fetch.
//     There is no fixture data, canned response or "simulated success" branch.
//   * No provider is marked live-verified by this file. Catalog verification
//     state lives in catalog.js and says configuration-required.
//   * Tokens never go into results, meta, error messages or defaults. Request
//     URLs are never included in failure envelopes (Trello carries the token in
//     query parameters). Redirects are refused so auth headers cannot follow a
//     cross-origin redirect.

import { createHash, createHmac } from 'node:crypto';
import {
  AdapterError, ERROR_CODES, actionInput, defineAdapter, ok, fail, prepareParams,
  redactSecrets, ADAPTER_API_VERSION,
} from './adapter-contract.js';
import { getCatalogEntry } from './catalog.js';

export const SAAS_ADAPTER_VERSION = '6.5.0';
export const SAAS_CONTRACT_NOTE = 'Credential-gated request builders + parsers; no provider is live-verified in this workstream.';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Validate a configured provider base URL: https, or http on loopback for local development. */
export function validateProviderBaseUrl(value, label = 'baseUrl') {
  let url;
  try { url = new URL(String(value)); } catch { throw new AdapterError(ERROR_CODES.INVALID_REQUEST, `${label} is not a valid URL.`); }
  if (url.username || url.password) throw new AdapterError(ERROR_CODES.INVALID_REQUEST, `${label} must not embed credentials.`);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) {
    throw new AdapterError(ERROR_CODES.INVALID_REQUEST, `${label} must use https (plain http is allowed only for loopback development).`);
  }
  return url.toString().replace(/\/+$/, '');
}

function credentialValues(cred) {
  const out = [];
  const walk = (v, depth = 0) => {
    if (depth > 4 || v == null) return;
    if (typeof v === 'string') { if (v.length >= 6) out.push(v); return; }
    if (typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(cred);
  return [...new Set(out)];
}

function scrub(text, cred) {
  return redactSecrets(String(text), credentialValues(cred));
}

/** Pull a short, human-readable provider error message out of common JSON shapes. */
export function providerErrorDetail(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const candidates = [
    payload.error?.message,
    Array.isArray(payload.errorMessages) ? payload.errorMessages.filter(Boolean).join('; ') : null,
    typeof payload.error === 'string' ? payload.error : null,
    payload.message,
    payload.error_description,
    payload.error_summary,
    payload.errmsg,
    payload.detail,
    payload.title,
    Array.isArray(payload.errors)
      ? payload.errors.map((e) => (typeof e === 'string' ? e : e?.message ?? e?.detail ?? e?.title)).filter(Boolean).join('; ')
      : null,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.replace(/\s+/g, ' ').trim().slice(0, 240);
  }
  return null;
}

function httpError(status, payload, { provider, cred, retryAfter = null }) {
  const detail = providerErrorDetail(payload);
  const suffix = detail ? ` — ${scrub(detail, cred)}` : '';
  if (status === 401) {
    return new AdapterError(ERROR_CODES.UNAUTHORIZED, `${provider} rejected the credential (HTTP 401)${suffix}`, { remedy: `Reconnect ${provider} and verify the token has not expired or been revoked.` });
  }
  if (status === 403) {
    return new AdapterError(ERROR_CODES.FORBIDDEN, `${provider} refused access with this credential (HTTP 403)${suffix}`, { remedy: `Check that the token has the required read scope and access to the selected resource for ${provider}.` });
  }
  if (status === 404) {
    return new AdapterError(ERROR_CODES.NOT_FOUND, `${provider} reported the selected resource was not found (HTTP 404)${suffix}`, { remedy: 'Verify the selected account, project, repository or zone and its identifier.' });
  }
  if (status === 429) {
    return new AdapterError(ERROR_CODES.RATE_LIMITED, `${provider} rate-limited this request (HTTP 429)${suffix}`, { remedy: 'Wait before retrying; narrow the request to reduce calls.', retryable: true, details: retryAfter ? { retryAfter } : null });
  }
  if (status >= 500) {
    return new AdapterError(ERROR_CODES.PROVIDER_UNAVAILABLE, `${provider} returned a server error (HTTP ${status})${suffix}`, { remedy: 'Retry later; the provider service may be temporarily unavailable.', retryable: true });
  }
  if (status === 400 || status === 422) {
    return new AdapterError(ERROR_CODES.INVALID_REQUEST, `${provider} rejected the request (HTTP ${status})${suffix}`, { remedy: 'Review the selected resource and parameters.' });
  }
  return new AdapterError(ERROR_CODES.ADAPTER_ERROR, `${provider} answered HTTP ${status}${suffix}`, { remedy: 'Check the provider status and the adapter configuration.' });
}

// ---------------------------------------------------------------------------
// Credential resolution
// ---------------------------------------------------------------------------

export function listCredentialFields(spec) {
  return (spec.credentialFields ?? []).map((f) => ({ ...f }));
}

function credentialSatisfied(spec, cred) {
  const alts = spec.credentialAlternatives ?? [(spec.credentialFields ?? []).filter((f) => f.required !== false).map((f) => f.name)];
  for (const alt of alts) {
    if (alt.every((name) => typeof cred?.[name] === 'string' && cred[name].length > 0)) return true;
  }
  return false;
}

function missingCredentialMessage(spec) {
  const alts = spec.credentialAlternatives ?? [];
  if (!alts.length) return 'a stored credential';
  return alts.map((alt) => alt.join(' + ')).join(' or ');
}

/**
 * Resolve a provider credential from ctx.getCredential(id), ctx.credentials[id],
 * or a flat ctx.credentials object that already carries the required fields.
 */
export async function resolveProviderCredential(spec, ctx = {}) {
  let cred = null;
  try {
    let raw;
    if (typeof ctx.getCredential === 'function') raw = await ctx.getCredential(spec.id);
    else if (ctx.credentials && typeof ctx.credentials === 'object') {
      if (ctx.credentials[spec.id] && typeof ctx.credentials[spec.id] === 'object') raw = ctx.credentials[spec.id];
      else if (credentialSatisfied(spec, ctx.credentials)) raw = ctx.credentials;
    }
    if (raw && typeof raw === 'object' && credentialSatisfied(spec, raw)) cred = raw;
  } catch { cred = null; }
  return cred;
}

// ---------------------------------------------------------------------------
// Request execution
// ---------------------------------------------------------------------------

function buildUrl(spec, req, cred, params, ctx) {
  let full;
  if (typeof req.url === 'string') {
    full = validateProviderBaseUrl(req.url, 'request URL');
  } else {
    const baseValue = typeof spec.baseUrl === 'function' ? spec.baseUrl(cred, params, ctx) : spec.baseUrl;
    if (!baseValue) throw new AdapterError(ERROR_CODES.INVALID_REQUEST, `${spec.id} has no base URL configured for this request.`);
    const base = validateProviderBaseUrl(baseValue, 'The provider base URL');
    const p = req.path ?? '/';
    full = base + (p.startsWith('/') ? p : `/${p}`);
  }
  const url = new URL(full);
  for (const [k, v] of Object.entries(req.query ?? {})) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) { for (const item of v) { if (item !== undefined && item !== null && item !== '') url.searchParams.append(k, String(item)); } }
    else url.searchParams.set(k, String(v));
  }
  return url;
}

async function executeRequest(spec, req, { cred, params, ctx, providerLabel }) {
  const fetchImpl = ctx.fetchImpl ?? spec.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new AdapterError(ERROR_CODES.ADAPTER_ERROR, 'No fetch implementation is available.');
  const url = buildUrl(spec, req, cred, params, ctx);
  const headers = {
    Accept: 'application/json',
    ...(spec.headers ?? {}),
    ...(req.headers ?? {}),
  };
  let body;
  if (req.body !== undefined) {
    if (typeof req.body === 'string') body = req.body;
    else { body = JSON.stringify(req.body); if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json'; }
  }
  const auth = typeof spec.authHeaders === 'function' ? spec.authHeaders(cred, ctx, req) : {};
  for (const [k, v] of Object.entries(auth)) { if (v !== undefined && v !== null) headers[k] = String(v); }
  const method = String(req.method ?? 'GET').toUpperCase();
  const timeoutMs = Math.min(Number(ctx.timeoutMs) || Number(spec.timeoutMs) || 15000, 45000);
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeoutSignal]) : timeoutSignal;

  let res;
  try {
    res = await fetchImpl(url, { method, headers, body, signal, redirect: 'error' });
  } catch (error) {
    if (timeoutSignal.aborted || error?.name === 'TimeoutError') {
      throw new AdapterError(ERROR_CODES.TIMEOUT, `${providerLabel} did not answer within ${timeoutMs} ms.`, { remedy: 'Retry with a narrower request or a longer timeout.', retryable: true });
    }
    if (ctx.signal?.aborted || error?.name === 'AbortError') {
      throw new AdapterError(ERROR_CODES.TIMEOUT, `The ${providerLabel} request was aborted.`, { retryable: true });
    }
    const causeCode = error?.cause?.code ?? error?.code ?? null;
    throw new AdapterError(ERROR_CODES.PROVIDER_UNAVAILABLE, `Could not reach ${providerLabel}.`, {
      remedy: 'Check the network connection and the provider base URL, then retry.',
      retryable: true,
      details: causeCode && /^[A-Z0-9_]+$/.test(String(causeCode)) ? { causeCode: String(causeCode) } : null,
    });
  }

  let text;
  try { text = await res.text(); } catch {
    throw new AdapterError(ERROR_CODES.PROVIDER_UNAVAILABLE, `${providerLabel} response stream was interrupted.`, { retryable: true });
  }
  if (text.length > 8 * 1024 * 1024) {
    throw new AdapterError(ERROR_CODES.INVALID_RESPONSE, `${providerLabel} returned a response larger than the 8 MB bound.`, { remedy: 'Narrow the request (lower the limit or select a smaller resource).' });
  }
  let data = null;
  if (text.trim().length) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!res.ok) {
    throw httpError(res.status, data ?? text, {
      provider: providerLabel, cred, retryAfter: res.headers?.get?.('retry-after') ?? null,
    });
  }
  if (data === null && text.trim().length) {
    // Some providers return text for certain endpoints; keep it bounded, never parse as success JSON.
    return { status: res.status, data: { text: text.slice(0, 2000) }, headers: res.headers, isText: true };
  }
  return { status: res.status, data, headers: res.headers };
}

// ---------------------------------------------------------------------------
// Adapter factory
// ---------------------------------------------------------------------------

function providerLabel(spec) {
  return getCatalogEntry(spec.id)?.shortName ?? spec.id;
}

function connectRemedy(spec) {
  return spec.connectRemedy ?? `Connect ${providerLabel(spec)} from Plugins → Discover; the read-only credential is stored in the OS keychain and never sent to the model.`;
}

/**
 * Build an adapter from a declarative provider spec.
 * spec: {
 *   id, baseUrl|string|fn, headers?, timeoutMs?,
 *   credentialFields: [{name,label,secret}], credentialAlternatives: [[...]],
 *   authHeaders(cred, ctx, req) => headers,
 *   operations: { [actionId]: { title, description, input, requests(params, {cred}) => [req], followUp?(primary, params, {cred}) => [req], parse(primary, {followUps, params, cred}) => data, validate?(params, {cred}) } },
 *   health?: { request(cred) => req, parse(data, {cred}) => object },
 *   maxFollowUps?
 * }
 */
export function createSaasAdapter(spec, { fetchImpl = null } = {}) {
  const entry = getCatalogEntry(spec.id);
  if (!entry) throw new Error(`unknown catalog entry for SaaS adapter: ${spec.id}`);
  if (fetchImpl) spec = { ...spec, fetchImpl };

  const operationEntries = Object.entries(spec.operations ?? {});
  const actions = operationEntries.map(([id, op]) => ({
    id,
    title: op.title,
    description: op.description ?? op.title,
    access: 'read',
    risk: 'low',
    input: op.input ?? actionInput({}),
  }));
  const actionsById = new Map(actions.map((a) => [a.id, a]));

  async function execute(actionId, params, ctx = {}) {
    const label = providerLabel(spec);
    try {
      const op = spec.operations?.[actionId];
      if (!op) return fail(ERROR_CODES.UNSUPPORTED, `Action ${String(actionId)} is not supported by ${spec.id}.`);
      const action = actionsById.get(actionId);
      const cred = await resolveProviderCredential(spec, ctx);
      if (!cred) {
        return fail(ERROR_CODES.CONFIGURATION_REQUIRED, `${label} is not connected: no ${missingCredentialMessage(spec)} configured.`, {
          remedy: connectRemedy(spec),
          details: { provider: spec.id, missingConfiguration: true, credentialFields: (spec.credentialFields ?? []).map((f) => f.name) },
        });
      }
      const p = prepareParams(action, params ?? {});
      if (typeof op.validate === 'function') {
        const problem = await op.validate(p, { cred, ctx });
        if (typeof problem === 'string' && problem) return fail(ERROR_CODES.INVALID_REQUEST, problem, { remedy: 'Adjust the action parameters.' });
      }
      const primaryRequests = op.requests(p, { cred, ctx });
      const primary = [];
      for (const req of primaryRequests) primary.push(await executeRequest(spec, req, { cred, params: p, ctx, providerLabel: label }));
      let followUps = [];
      if (typeof op.followUp === 'function') {
        const followReqs = op.followUp(primary, p, { cred, ctx }) ?? [];
        const cap = spec.maxFollowUps ?? 10;
        if (followReqs.length > cap) throw new AdapterError(ERROR_CODES.INVALID_RESPONSE, `${label} follow-up request count exceeds the bound of ${cap}.`);
        for (const req of followReqs) followUps.push(await executeRequest(spec, req, { cred, params: p, ctx, providerLabel: label }));
      }
      const data = op.parse(primary, { followUps, params: p, cred, ctx });
      return ok(data, {
        provider: spec.id, bounded: true, readOnly: true, live: true,
        requestCount: primary.length + followUps.length,
      });
    } catch (error) {
      if (error instanceof AdapterError) {
        return fail(error.code, scrub(error.message, null), { remedy: error.remedy ? scrub(error.remedy, null) : null, retryable: error.retryable, details: error.details });
      }
      return fail(ERROR_CODES.ADAPTER_ERROR, `The ${label} adapter failed before completing the action.`, { remedy: 'Check the adapter configuration and try again.', details: { provider: spec.id } });
    }
  }

  async function healthCheck(ctx = {}) {
    const label = providerLabel(spec);
    try {
      const cred = await resolveProviderCredential(spec, ctx);
      if (!cred) {
        return fail(ERROR_CODES.CONFIGURATION_REQUIRED, `${label} is not connected: no ${missingCredentialMessage(spec)} configured.`, { remedy: connectRemedy(spec), details: { provider: spec.id, missingConfiguration: true } });
      }
      if (!spec.health) {
        return ok({ connected: true, credentialPresent: true, verified: false, note: 'A credential is configured. Run a listed read action to verify provider access.' });
      }
      const req = typeof spec.health.request === 'function' ? spec.health.request(cred, ctx) : spec.health.request;
      const primary = await executeRequest(spec, req, { cred, params: {}, ctx, providerLabel: label });
      const extra = typeof spec.health.parse === 'function' ? spec.health.parse(primary.data, { cred, ctx }) : {};
      return ok({ connected: true, credentialPresent: true, verified: true, ...extra }, { provider: spec.id, live: true });
    } catch (error) {
      if (error instanceof AdapterError) return fail(error.code, error.message, { remedy: error.remedy, retryable: error.retryable, details: error.details });
      return fail(ERROR_CODES.ADAPTER_ERROR, `The ${label} health check failed.`, { remedy: 'Check the credentials and provider URL, then retry.' });
    }
  }

  async function discoverAccounts(ctx = {}) {
    const list = Array.isArray(ctx.accounts) ? ctx.accounts : [];
    return ok(list.slice(0, 50).map((a) => ({
      id: String(a?.id ?? ''), label: String(a?.label ?? a?.id ?? ''), kind: a?.kind ?? 'account', connected: a?.connected !== false,
    })).filter((a) => a.id.length > 0));
  }

  async function disconnect(ctx = {}) {
    const label = providerLabel(spec);
    let removed = false;
    if (typeof ctx.removeCredential === 'function') {
      try { removed = Boolean(await ctx.removeCredential(spec.id)); } catch { removed = false; }
    }
    return ok({
      provider: spec.id,
      localCredentialRemoved: removed,
      externalRevocationRequired: true,
      revocationUrl: spec.revocationUrl ?? null,
      note: `Delete the stored ${label} credential locally and revoke the grant in the provider's account settings${spec.revocationUrl ? ` (${spec.revocationUrl})` : ''}.`,
    });
  }

  return defineAdapter({
    id: spec.id,
    apiVersion: ADAPTER_API_VERSION,
    version: SAAS_ADAPTER_VERSION,
    name: entry.name,
    category: entry.group,
    description: entry.description,
    aliases: [...entry.aliases],
    icon: entry.icon,
    prerequisites: [...entry.prerequisites],
    environments: [...entry.environments],
    authMethods: entry.authMethods.map((m) => ({ ...m })),
    scopes: [...entry.scopes],
    actions,
    risk: 'low',
    timeouts: { defaultMs: spec.timeoutMs ?? 20000, maxMs: spec.maxMs ?? 45000 },
    capabilities: { readOnly: true, network: true, credentialGated: true, verification: 'configuration-required' },
    healthCheck,
    discoverAccounts,
    disconnect,
    execute,
  });
}

export function createSaasAdapters(specs, deps = {}) {
  return specs.map((spec) => createSaasAdapter(spec, deps));
}

// ---------------------------------------------------------------------------
// AWS Signature Version 4 (used by the AWS adapter)
// ---------------------------------------------------------------------------

function sha256Hex(value) { return createHash('sha256').update(value).digest('hex'); }
function hmac(key, value) { return createHmac('sha256', key).update(value).digest(); }

/** RFC 3986 encoding used by SigV4 (encodeURIComponent plus !'()*). */
export function awsUriEncode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function amzDate(date) {
  const iso = date.toISOString(); // 2026-12-21T12:36:00.000Z
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Sign an AWS API request with SigV4.
 * Matches the published AWS documentation example (iam ListUsers,
 * 2015-08-30T12:36:00Z -> signature 5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7).
 */
export function signAwsV4({ method = 'GET', url, headers = {}, credentials, region, service, now = new Date() }) {
  if (!credentials?.accessKeyId || !credentials?.secretAccessKey) throw new AdapterError(ERROR_CODES.CONFIGURATION_REQUIRED, 'AWS credentials are missing.');
  const u = new URL(url);
  const dateStamp = amzDate(now).slice(0, 8);
  const timestamp = amzDate(now);
  const canonicalUri = u.pathname.split('/').map((seg) => awsUriEncode(decodeURIComponent(seg))).join('/') || '/';
  const pairs = [...u.searchParams.entries()].map(([k, v]) => [awsUriEncode(k), awsUriEncode(v)]);
  pairs.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  const canonicalQuery = pairs.map(([k, v]) => `${k}=${v}`).join('&');

  const lowerHeaders = {};
  for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  lowerHeaders.host = u.host;
  lowerHeaders['x-amz-date'] = timestamp;
  if (credentials.sessionToken) lowerHeaders['x-amz-security-token'] = String(credentials.sessionToken);
  const signedNames = Object.keys(lowerHeaders).sort();
  const canonicalHeaders = signedNames.map((k) => `${k}:${lowerHeaders[k]}\n`).join('');
  const signedHeaders = signedNames.join(';');
  const payloadHash = sha256Hex('');
  const canonicalRequest = [method.toUpperCase(), canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', timestamp, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${credentials.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const outHeaders = { ...headers, 'X-Amz-Date': timestamp, Authorization: authorization };
  if (credentials.sessionToken) outHeaders['X-Amz-Security-Token'] = String(credentials.sessionToken);
  return { headers: outHeaders, canonicalRequest, stringToSign, signature, signedHeaders, credentialScope: scope, amzDate: timestamp };
}

function xmlField(xml, tag) {
  const m = String(xml ?? '').match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim() : null;
}

/**
 * AWS adapter: SigV4-signed read-only calls for STS GetCallerIdentity and
 * Lambda ListFunctions. Credentials come from an approved named profile
 * (accessKeyId, secretAccessKey, optional sessionToken, optional region).
 */
export function createAwsAdapter({ fetchImpl = null } = {}) {
  const entry = getCatalogEntry('aws');
  const regionPattern = '^[a-z]{2}(-[a-z]+)+-[0-9]+$';
  const actions = [
    {
      id: 'identity.verify', title: 'Verify account and role', access: 'read', risk: 'low',
      description: 'Call STS GetCallerIdentity with SigV4 and return the account, ARN and user ID.',
      input: actionInput({ region: { type: 'string', pattern: regionPattern, description: 'AWS region, e.g. us-east-1 (optional when the profile has one).' } }),
    },
    {
      id: 'lambda.list', title: 'List Lambda functions', access: 'read', risk: 'low',
      description: 'List authorized Lambda functions in a region, with runtime, state, memory and timeout.',
      input: actionInput({
        region: { type: 'string', pattern: regionPattern, description: 'AWS region, e.g. us-east-1 (optional when the profile has one).' },
        limit: { type: 'integer', min: 1, max: 50, default: 50 },
      }),
    },
  ];
  const actionsById = new Map(actions.map((a) => [a.id, a]));

  function haveCredential(cred) { return Boolean(cred && cred.accessKeyId && cred.secretAccessKey); }

  async function signedFetch({ url, region, service, cred, ctx, label }) {
    const f = ctx.fetchImpl ?? fetchImpl ?? globalThis.fetch;
    if (typeof f !== 'function') throw new AdapterError(ERROR_CODES.ADAPTER_ERROR, 'No fetch implementation is available.');
    const signed = signAwsV4({ url, region, service, credentials: cred, now: ctx.now ? new Date(ctx.now) : new Date() });
    const timeoutMs = Math.min(Number(ctx.timeoutMs) || 15000, 45000);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeoutSignal]) : timeoutSignal;
    let res;
    try {
      res = await f(url, { method: 'GET', headers: { Accept: 'application/json', ...signed.headers }, signal, redirect: 'error' });
    } catch (error) {
      if (timeoutSignal.aborted || error?.name === 'TimeoutError') throw new AdapterError(ERROR_CODES.TIMEOUT, `${label} did not answer within ${timeoutMs} ms.`, { retryable: true });
      throw new AdapterError(ERROR_CODES.PROVIDER_UNAVAILABLE, `Could not reach ${label}.`, { remedy: 'Check the network connection and region, then retry.', retryable: true });
    }
    const text = await res.text();
    if (text.length > 8 * 1024 * 1024) throw new AdapterError(ERROR_CODES.INVALID_RESPONSE, `${label} response exceeded the 8 MB bound.`);
    let data = null;
    try { data = JSON.parse(text); } catch { /* XML or error body */ }
    if (!res.ok) {
      const detail = data ? providerErrorDetail(data) : xmlField(text, 'Message') ?? xmlField(text, 'message');
      const clean = detail ? scrub(String(detail).slice(0, 200), cred) : null;
      if (res.status === 403 || /AccessDenied|not authorized/i.test(clean ?? '')) {
        throw new AdapterError(ERROR_CODES.FORBIDDEN, `AWS denied this read call (HTTP ${res.status})${clean ? ` — ${clean}` : ''}`, { remedy: 'Grant sts:GetCallerIdentity / lambda:ListFunctions to this role in the selected account.' });
      }
      if (res.status === 401 || /InvalidClientTokenId|SignatureDoesNotMatch|ExpiredToken/i.test(clean ?? '')) {
        throw new AdapterError(ERROR_CODES.UNAUTHORIZED, `AWS rejected the profile credentials (HTTP ${res.status})${clean ? ` — ${clean}` : ''}`, { remedy: 'Refresh the AWS SSO session (`aws sso login --profile <name>`) and reconnect.' });
      }
      if (res.status === 429) throw new AdapterError(ERROR_CODES.RATE_LIMITED, 'AWS throttled this request (HTTP 429).', { retryable: true });
      if (res.status >= 500) throw new AdapterError(ERROR_CODES.PROVIDER_UNAVAILABLE, `AWS returned a server error (HTTP ${res.status}).`, { retryable: true });
      throw new AdapterError(ERROR_CODES.INVALID_REQUEST, `AWS rejected the read request (HTTP ${res.status})${clean ? ` — ${clean}` : ''}`);
    }
    return { text, data };
  }

  async function getCred(ctx) {
    try {
      let raw;
      if (typeof ctx.getCredential === 'function') raw = await ctx.getCredential('aws');
      else if (ctx.credentials && typeof ctx.credentials === 'object') raw = ctx.credentials.aws && typeof ctx.credentials.aws === 'object' ? ctx.credentials.aws : ctx.credentials;
      return haveCredential(raw) ? raw : null;
    } catch { return null; }
  }

  async function execute(actionId, params, ctx = {}) {
    try {
      const action = actionsById.get(actionId);
      if (!action) return fail(ERROR_CODES.UNSUPPORTED, `AWS action ${String(actionId)} is not supported.`);
      const p = prepareParams(action, params ?? {});
      const cred = await getCred(ctx);
      if (!cred) {
        return fail(ERROR_CODES.CONFIGURATION_REQUIRED, 'AWS is not connected: no named-profile credentials (accessKeyId + secretAccessKey, optional sessionToken) are configured.', {
          remedy: 'Run `aws configure sso --profile <name>` and `aws sso login --profile <name>`, then connect the profile by name. No secret is ever sent to the model.',
          details: { provider: 'aws', missingConfiguration: true },
        });
      }
      const region = p.region ?? cred.region ?? null;
      if (!region) return fail(ERROR_CODES.INVALID_REQUEST, 'region is required (pass it in the action or set it on the AWS profile).', { remedy: 'Choose an authorized region such as us-east-1.' });

      if (actionId === 'identity.verify') {
        const url = `https://sts.${region}.amazonaws.com/?Action=GetCallerIdentity&Version=2011-06-15`;
        const { text } = await signedFetch({ url, region, service: 'sts', cred, ctx, label: 'AWS STS' });
        return ok({ account: xmlField(text, 'Account'), arn: xmlField(text, 'Arn'), userId: xmlField(text, 'UserId'), region }, { provider: 'aws', bounded: true, readOnly: true, live: true, requestCount: 1 });
      }

      const limit = p.limit ?? 50;
      const url = `https://lambda.${region}.amazonaws.com/2015-03-31/functions?MaxItems=${encodeURIComponent(String(limit))}`;
      const { data } = await signedFetch({ url, region, service: 'lambda', cred, ctx, label: 'AWS Lambda' });
      const functions = Array.isArray(data?.Functions) ? data.Functions.slice(0, limit).map((f) => ({
        name: f.FunctionName ?? null, arn: f.FunctionArn ?? null, runtime: f.Runtime ?? null, state: f.State ?? null,
        stateReason: f.StateReason ?? null, timeout: f.Timeout ?? null, memorySize: f.MemorySize ?? null, lastModified: f.LastModified ?? null,
      })) : [];
      return ok({ region, count: functions.length, functions, nextMarker: data?.NextMarker ?? null }, { provider: 'aws', bounded: true, readOnly: true, live: true, requestCount: 1 });
    } catch (error) {
      if (error instanceof AdapterError) return fail(error.code, scrub(error.message, null), { remedy: error.remedy, retryable: error.retryable, details: error.details });
      return fail(ERROR_CODES.ADAPTER_ERROR, 'The AWS adapter failed before completing the action.');
    }
  }

  async function healthCheck(ctx = {}) {
    const cred = await getCred(ctx);
    if (!cred) return fail(ERROR_CODES.CONFIGURATION_REQUIRED, 'AWS is not connected: no named-profile credentials are configured.', { remedy: 'Run `aws configure sso --profile <name>` and `aws sso login --profile <name>`, then connect the profile.' });
    const result = await execute('identity.verify', { region: ctx.region ?? cred.region ?? 'us-east-1' }, ctx);
    if (!result.ok) return result;
    return ok({ connected: true, credentialPresent: true, verified: true, account: result.data.account, arn: result.data.arn });
  }

  async function discoverAccounts(ctx = {}) {
    const list = Array.isArray(ctx.accounts) ? ctx.accounts : [];
    return ok(list.slice(0, 50).map((a) => ({ id: String(a?.id ?? ''), label: String(a?.label ?? a?.id ?? ''), kind: 'aws-profile', connected: a?.connected !== false })).filter((a) => a.id));
  }

  async function disconnect(ctx = {}) {
    const label = providerLabel(spec);
    let removed = false;
    if (typeof ctx.removeCredential === 'function') { try { removed = Boolean(await ctx.removeCredential('aws')); } catch { removed = false; } }
    return ok({ provider: 'aws', localCredentialRemoved: removed, externalRevocationRequired: true, revocationUrl: 'https://console.aws.amazon.com/iam/home#/users', note: 'Remove the stored profile session locally; revoke the IAM Identity Center session or rotate access keys in the AWS console if needed.' });
  }

  return defineAdapter({
    id: 'aws', apiVersion: ADAPTER_API_VERSION, version: SAAS_ADAPTER_VERSION, name: entry.name, category: entry.group,
    description: entry.description, aliases: [...entry.aliases], icon: entry.icon, prerequisites: [...entry.prerequisites],
    environments: [...entry.environments], authMethods: entry.authMethods.map((m) => ({ ...m })), scopes: [...entry.scopes],
    actions, risk: 'low', timeouts: { defaultMs: 20000, maxMs: 45000 },
    capabilities: { readOnly: true, network: true, credentialGated: true, verification: 'configuration-required', signing: 'aws-sigv4' },
    healthCheck, discoverAccounts, disconnect, execute,
  });
}
