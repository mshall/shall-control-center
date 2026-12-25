// V10 H01/H05 — OPT-IN real Chromium validation of the static offline help export.
//
// The default test run skips this entire file. The browser validation runs only
// with the explicit gate below:
//
//   SHALL_V10_HELP_STATIC_BROWSER=1 \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-h01-help-static-browser.test.js
//
// What it does (no product/source edits; only temp files + evidence files):
//   - renders the merged `docs/help/shall-help.v1.json` (v1.4.6) through the pure
//     `helpStaticRenderer` module;
//   - verifies `verifyHelpStaticExport`, then runs negative controls that modify
//     exported HTML and confirm verification fails (hash detection, not authenticity);
//   - writes the export to a temp directory and serves ONLY allow-listed export
//     files from a loopback-only HTTP server on an ephemeral port;
//   - launches real headless Chromium (playwright-core) and blocks + records every
//     non-local request, checks CSP enforcement/hashes/no normal console errors,
//     English + Arabic RTL/lang/dir, TOC/deep-link anchors, local search through
//     the text input for the named benchmark queries, read-only contextual links,
//     keyboard focus/Escape, reduced motion, escaping/XSS, mobile 390 overflow and
//     an offline (`offline: true`) file:// load of the same temp export;
//   - writes `reports/evidence/v10-h01-help-static-browser-2026-12-23.json` and
//     four PNG screenshots (en/ar desktop/mobile).
//
// Optional overrides:
//   SHALL_V10_HELP_STATIC_BROWSER_EVIDENCE=<path>       evidence JSON path
//   SHALL_V10_HELP_STATIC_BROWSER_SCREENSHOT_DIR=<dir> screenshot directory
//   SHALL_V10_HELP_STATIC_BROWSER_COMMIT=<sha>          tested commit recorded in evidence
//   SHALL_PLAYWRIGHT_CORE_PATH=<module dir>             explicit playwright-core module
//
// The XSS check calls the exported pure `escapeHtml` on hostile strings and
// asserts the browser DOM never creates script/HTML from the payload. The
// renderer refuses unsafe input, so this is the renderer-exported escaping
// surface, not a claim that the source data contains hostile strings.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';

import {
  HELP_STATIC_CAPABILITIES,
  HELP_STATIC_MANIFEST_FILE,
  escapeHtml,
  renderHelpStaticSite,
  verifyHelpStaticExport,
} from '../../../packages/shall-product/src/helpStaticRenderer.js';
import { helpSourceHash } from '../../../packages/shall-product/src/helpBundle.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const RENDERER_PATH = path.join(REPO_ROOT, 'packages/shall-product/src/helpStaticRenderer.js');
// Current merged help source version (docs/help/shall-help.v1.json, updated
// through v1.4.6; the W761-F8 lane found this pin still at 1.2.0).
const EXPECTED_HELP_SOURCE_VERSION = '1.4.6';

const RUN_LIVE = process.env.SHALL_V10_HELP_STATIC_BROWSER === '1';
const EVIDENCE_PATH = process.env.SHALL_V10_HELP_STATIC_BROWSER_EVIDENCE
  ? path.resolve(process.cwd(), process.env.SHALL_V10_HELP_STATIC_BROWSER_EVIDENCE)
  : path.join(REPO_ROOT, 'reports/evidence/v10-h01-help-static-browser-2026-12-23.json');
const SCREENSHOT_DIR = process.env.SHALL_V10_HELP_STATIC_BROWSER_SCREENSHOT_DIR
  ? path.resolve(process.cwd(), process.env.SHALL_V10_HELP_STATIC_BROWSER_SCREENSHOT_DIR)
  : path.dirname(EVIDENCE_PATH);
const TESTED_COMMIT = process.env.SHALL_V10_HELP_STATIC_BROWSER_COMMIT || null;
const SCREENSHOT_PREFIX = 'v10-h01-help-static-browser-';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [process.env.SHALL_PLAYWRIGHT_CORE_PATH, 'playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try {
      const mod = req(candidate);
      if (mod && mod.chromium) return mod;
    } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? 'opt-in V10 H01/H05 static-help browser validation: set SHALL_V10_HELP_STATIC_BROWSER=1'
  : false;

const sha256String = (value) => createHash('sha256').update(String(value), 'utf8').digest('hex');
const sha256Buffer = (value) => createHash('sha256').update(value).digest('hex');
const sha256Base64 = (value) => createHash('sha256').update(String(value), 'utf8').digest('base64');

// Installed into every browser page before any page script. It only records
// securitypolicyviolation events in-memory for the test; it is not source code.
function installCspCollector() {
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__cspViolations.push({
      violatedDirective: event.violatedDirective,
      effectiveDirective: event.effectiveDirective,
      blockedURI: event.blockedURI,
      disposition: event.disposition,
    });
  });
}

const NAMED_QUERIES = Object.freeze(['ازاي أوقف الوكيل؟', 'restore backup', 'revoke device']);

test('V10 H01/H05 static help export — real Chromium browser validation (opt-in)', { skip: SKIP_LIVE }, async () => {
  const evidence = {
    schema: 'shall.v10.help-static-browser.evidence.v1',
    id: 'v10-h01-help-static-browser-2026-12-23',
    task: 'SW-334/H01/H05',
    workstream: 'V10 H01/H05 — offline help static export real-browser validation',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    branch: 'swarm/v10-h01-h05-help-static-browser-validation',
    baseCommit: 'af6ecc7e3130ea4f5ed47f3e6ba0fe1462c81c76',
    testedCommit: TESTED_COMMIT,
    optInEnv: 'SHALL_V10_HELP_STATIC_BROWSER=1',
    command: 'SHALL_V10_HELP_STATIC_BROWSER=1 node --test --test-reporter=spec apps/local-runtime/test/v10-h01-help-static-browser.test.js',
    result: 'running',
    ok: false,
    source: null,
    renderer: null,
    testFile: null,
    toolchain: null,
    export: null,
    integrity: null,
    negativeControls: [],
    server: null,
    browser: null,
    network: null,
    offline: null,
    diagnostics: {
      consoleErrors: [],
      consoleWarnings: [],
      pageErrors: [],
      probeConsoleErrors: [],
      probePageErrors: [],
      dialogs: [],
    },
    csp: { normalViolations: [], probe: null },
    namedQueryResults: [],
    checkDetails: {},
    navigation: null,
    a11y: null,
    responsive: null,
    screenshots: [],
    limits: [
      'Headless Chromium only (Playwright 1.66.1 / Chrome for Testing on this macOS host); no Firefox/WebKit/Safari, no screen reader, no voice control, no 200% zoom matrix.',
      'Standalone static export only. No packaged app/offline installer proof and no product UI wiring; the export is written to a temp directory and served by a test-owned loopback HTTP server.',
      'Offline proof uses the same temp exported file:// pages in a Playwright context with offline:true (navigator.onLine false). It is an emulated offline context, not a physical network disconnect; all non-local requests were blocked/recorded.',
      'Viewports exercised: 1440x900 desktop plus 390x844 (DPR 2, mobile emulation). Screenshots are viewport (top-of-page) PNGs, not full-page captures. Dark scheme and print CSS were not screenshot-audited.',
      'CSP is the renderer meta policy (not an HTTP response header); enforcement was probed by appending an un-hashed inline script and observing securitypolicyviolation + non-execution after normal checks.',
      'The in-page read-only proof observes URL/document identity, no network requests, no dialogs, no storage changes, no product action controls and prevented submits. It cannot prove the absence of every conceivable side effect in some other host.',
      'Search quality is checked only for the three named benchmark query strings per the source benchmark locale coverage (restore backup and revoke device in both en and ar; the Arabic stop-agent query in ar). No latency benchmark or full 154-query benchmark is claimed here.',
      'Manifest hashes prove accidental/naive tamper detection, not authenticity/signature provenance.',
      'XSS assertions are browser-DOM assertions on the renderer escaping boundary (escaped hostile strings) plus the source bundle validation; the merged help source itself does not contain those hostile strings. No source file was edited by this test.',
    ],
  };

  const checks = {};
  const failures = [];
  const check = (name, condition, details) => {
    const passed = Boolean(condition);
    checks[name] = passed;
    if (details !== undefined) evidence.checkDetails[name] = details;
    if (!passed) failures.push(name);
    return passed;
  };
  const must = (name, condition, details) => {
    if (!check(name, condition, details)) throw new Error(`V10 static-help browser check failed: ${name}`);
    return true;
  };

  let browser = null;
  let server = null;
  let tempDir = null;
  let fatalError = null;

  try {
    must('playwrightCoreResolvable', Boolean(playwright), {
      candidates: [process.env.SHALL_PLAYWRIGHT_CORE_PATH || null, 'playwright-core'].filter(Boolean),
    });
    if (!playwright) throw new Error('playwright-core not resolvable; set SHALL_PLAYWRIGHT_CORE_PATH');

    // ---------------------------------------------------------------------
    // 1. Source + pure export + integrity verification
    // ---------------------------------------------------------------------
    const sourceText = readFileSync(SOURCE_PATH, 'utf8');
    const source = JSON.parse(sourceText);
    const rendererText = readFileSync(RENDERER_PATH, 'utf8');
    const testText = readFileSync(fileURLToPath(import.meta.url), 'utf8');

    evidence.source = {
      path: 'docs/help/shall-help.v1.json',
      schema: source.schema,
      version: source.version,
      updatedAt: source.updatedAt,
      sha256: sha256String(sourceText),
      bytes: Buffer.byteLength(sourceText, 'utf8'),
      articles: Array.isArray(source.articles) ? source.articles.length : null,
      locales: Array.isArray(source.locales) ? source.locales : null,
      errorCodes: Array.isArray(source.errorCodes) ? source.errorCodes.length : null,
      flags: Array.isArray(source.flags) ? source.flags.length : null,
      interactiveEntries: Array.isArray(source.interactiveEntries) ? source.interactiveEntries.length : null,
      benchmarkQueries: Array.isArray(source.benchmark?.queries) ? source.benchmark.queries.length : null,
    };
    evidence.renderer = {
      path: 'packages/shall-product/src/helpStaticRenderer.js',
      sha256: sha256String(rendererText),
      bytes: Buffer.byteLength(rendererText, 'utf8'),
    };
    evidence.testFile = {
      path: 'apps/local-runtime/test/v10-h01-help-static-browser.test.js',
      sha256: sha256String(testText),
      bytes: Buffer.byteLength(testText, 'utf8'),
    };

    must('sourceSchemaAndVersionV146', source.schema === 'shall.help.source.v1' && source.version === EXPECTED_HELP_SOURCE_VERSION, {
      schema: source.schema,
      version: source.version,
    });

    const exportResult = renderHelpStaticSite(source);
    const secondRender = renderHelpStaticSite(source);
    const manifest = exportResult.manifest;
    const filesByName = new Map(exportResult.files.map((file) => [file.name, file]));

    evidence.export = {
      schema: exportResult.schema,
      version: exportResult.version,
      locales: exportResult.locales,
      defaultLocale: exportResult.defaultLocale,
      generatedAt: exportResult.generatedAt,
      files: exportResult.files.map((file) => ({
        name: file.name,
        mediaType: file.mediaType,
        bytes: file.bytes,
        sha256: file.sha256,
        locale: file.locale ?? null,
        direction: file.direction ?? null,
      })),
      manifest: {
        schema: manifest.schema,
        version: manifest.version,
        algorithm: manifest.algorithm,
        locales: manifest.locales,
        defaultLocale: manifest.defaultLocale,
        fallbackLocale: manifest.fallbackLocale,
        source: manifest.source,
        bundleExportDigest: manifest.bundleExportDigest,
        counts: manifest.counts,
        helpCapability: manifest.helpCapability,
        validationOk: manifest.validation?.ok ?? null,
        validationFailureCount: manifest.validation?.summary?.failures ?? null,
        validationWarningCount: manifest.validation?.warnings?.length ?? null,
        validationCheckGroups: Object.keys(manifest.validation?.checks ?? {}),
        filesListed: Array.isArray(manifest.files) ? manifest.files.map((f) => f.name) : null,
      },
    };

    check(
      'exportSchemaAndVersion',
      exportResult.schema === 'shall.help.static.export.v1' && exportResult.version === '1.0.0',
      { schema: exportResult.schema, version: exportResult.version },
    );
    check(
      'exportLocalesAreEnglishAndArabic',
      Array.isArray(exportResult.locales)
        && exportResult.locales.length === 2
        && exportResult.locales.includes('en')
        && exportResult.locales.includes('ar'),
      { locales: exportResult.locales, defaultLocale: exportResult.defaultLocale },
    );
    check(
      'exportFileSetIsTwoHtmlPagesAndManifest',
      [...filesByName.keys()].sort().join(',') === ['ar/index.html', 'en/index.html', HELP_STATIC_MANIFEST_FILE].sort().join(','),
      { names: [...filesByName.keys()] },
    );
    check(
      'exportHtmlLanguageAndDirectionDescriptors',
      filesByName.get('en/index.html')?.locale === 'en'
        && filesByName.get('en/index.html')?.direction === 'ltr'
        && filesByName.get('ar/index.html')?.locale === 'ar'
        && filesByName.get('ar/index.html')?.direction === 'rtl',
      {
        en: { locale: filesByName.get('en/index.html')?.locale, direction: filesByName.get('en/index.html')?.direction },
        ar: { locale: filesByName.get('ar/index.html')?.locale, direction: filesByName.get('ar/index.html')?.direction },
      },
    );
    check(
      'exportIsDeterministicAcrossTwoRenders',
      exportResult.files.length === secondRender.files.length
        && exportResult.files.every((file, index) => file.name === secondRender.files[index].name
          && file.sha256 === secondRender.files[index].sha256
          && file.bytes === secondRender.files[index].bytes
          && file.content === secondRender.files[index].content)
        && JSON.stringify(exportResult.manifest) === JSON.stringify(secondRender.manifest),
      { files: exportResult.files.length },
    );

    const descriptorFailures = [];
    for (const file of exportResult.files) {
      const actualHash = sha256String(file.content);
      const actualBytes = Buffer.byteLength(file.content, 'utf8');
      if (file.sha256 !== actualHash) descriptorFailures.push(`${file.name}:sha256`);
      if (file.bytes !== actualBytes) descriptorFailures.push(`${file.name}:bytes`);
      const entry = manifest.files.find((candidate) => candidate.name === file.name);
      if (file.name !== HELP_STATIC_MANIFEST_FILE) {
        if (!entry) descriptorFailures.push(`${file.name}:missing-manifest-entry`);
        else {
          if (entry.sha256 !== actualHash) descriptorFailures.push(`${file.name}:manifest-sha256`);
          if (entry.bytes !== actualBytes) descriptorFailures.push(`${file.name}:manifest-bytes`);
          if (entry.mediaType !== file.mediaType) descriptorFailures.push(`${file.name}:manifest-mediaType`);
        }
      }
    }
    check('exportDescriptorHashesBytesAndManifestEntriesMatch', descriptorFailures.length === 0, {
      failures: descriptorFailures,
    });

    const manifestFile = filesByName.get(HELP_STATIC_MANIFEST_FILE);
    let parsedManifestMatches = false;
    try {
      parsedManifestMatches = isDeepStrictEqual(JSON.parse(manifestFile.content), manifest);
    } catch { /* reported below */ }
    check(
      'manifestFileContentEqualsManifestObject',
      Boolean(manifestFile) && manifestFile.sha256 === sha256String(manifestFile.content)
        && parsedManifestMatches,
      { manifestFileSha256: manifestFile?.sha256 ?? null },
    );

    const verification = verifyHelpStaticExport(exportResult);
    const verificationAgain = verifyHelpStaticExport(exportResult);
    const failedVerificationGroups = Object.entries(verification.checks)
      .filter(([, passed]) => !passed)
      .map(([group]) => group);

    evidence.integrity = {
      schema: verification.schema,
      ok: verification.ok,
      valid: verification.valid,
      failures: verification.failures,
      failedGroups: failedVerificationGroups,
      groups: verification.checks,
      summary: verification.summary,
      repeatedVerificationOk: verificationAgain.ok,
      manifestClaimOk: manifest.validation?.ok === true,
      exportValidationOk: exportResult.validation?.ok === true,
      helpCapabilityMatches: JSON.stringify(exportResult.helpCapability) === JSON.stringify(HELP_STATIC_CAPABILITIES)
        && JSON.stringify(manifest.helpCapability) === JSON.stringify(HELP_STATIC_CAPABILITIES),
      sourceHashMatches: manifest.source?.sourceHash === helpSourceHash(source),
    };

    check(
      'verifyHelpStaticExportIntegrityPasses',
      verification.ok === true && verification.valid === true
        && verification.failures.length === 0
        && verification.summary.failures === 0,
      { ok: verification.ok, summary: verification.summary, failedGroups: failedVerificationGroups },
    );
    check('verifyHelpStaticExportAllGroupsTrue', failedVerificationGroups.length === 0, {
      failedGroups: failedVerificationGroups,
      groups: verification.checks,
    });
    check('verifyHelpStaticExportRepeatable', verificationAgain.ok === true);
    check(
      'manifestAndExportValidationClaimsAgree',
      manifest.validation?.ok === true && exportResult.validation?.ok === true,
      {
        manifestClaim: manifest.validation?.ok,
        exportValidation: exportResult.validation?.ok,
        warnings: manifest.validation?.warnings?.length ?? null,
      },
    );
    check(
      'manifestCountsMatchSourceAndExport',
      manifest.counts?.files === 2
        && manifest.counts?.pages === 2
        && manifest.counts?.locales === 2
        && manifest.counts?.articlesPerLocale?.en === source.articles.length
        && manifest.counts?.articlesPerLocale?.ar === source.articles.length
        && manifest.counts?.searchDocuments === source.articles.length * 2
        && manifest.counts?.errorCodes === source.errorCodes.length
        && manifest.counts?.flags === source.flags.length,
      { counts: manifest.counts, source: evidence.source },
    );
    check(
      'manifestPinsMergedSourceV146AndHash',
      manifest.source?.schema === 'shall.help.source.v1'
        && manifest.source?.version === EXPECTED_HELP_SOURCE_VERSION
        && manifest.source?.sourceHash === helpSourceHash(source)
        && evidence.source.version === EXPECTED_HELP_SOURCE_VERSION,
      { source: manifest.source },
    );
    check(
      'helpCapabilityStatementIsReadOnlyNoNetworkNoAction',
      exportResult.helpCapability?.readOnly === true
        && exportResult.helpCapability?.noAction === true
        && exportResult.helpCapability?.network === false
        && exportResult.helpCapability?.externalRequests === false
        && exportResult.helpCapability?.actionTaken === 'none'
        && JSON.stringify(exportResult.helpCapability) === JSON.stringify(HELP_STATIC_CAPABILITIES),
      exportResult.helpCapability,
    );
    check(
      'exportHtmlHasNoExternalSchemesOrInlineHandlersInManifestValidation',
      verification.checks?.external === true && verification.checks?.handlers === true
        && verification.checks?.actions === true && verification.checks?.csp === true
        && verification.checks?.script === true && verification.checks?.secrets === true,
      {
        external: verification.checks?.external,
        handlers: verification.checks?.handlers,
        actions: verification.checks?.actions,
        csp: verification.checks?.csp,
        script: verification.checks?.script,
        secrets: verification.checks?.secrets,
      },
    );

    // Negative controls: tamper copies, never the live export used for serving.
    const tamperRaw = structuredClone(exportResult);
    const rawEn = tamperRaw.files.find((file) => file.name === 'en/index.html');
    const rawBefore = rawEn.content;
    rawEn.content = rawEn.content.replace('</title>', ' (tampered)</title>');
    const rawVerification = verifyHelpStaticExport(tamperRaw);
    evidence.negativeControls.push({
      id: 'html-content-changed-descriptor-unchanged',
      changed: rawEn.content !== rawBefore,
      ok: rawVerification.ok,
      failureCodes: [...new Set(rawVerification.failures.map((failure) => failure.code))],
      failedGroups: [...new Set(rawVerification.failures.map((failure) => failure.group))],
      failureCount: rawVerification.failures.length,
    });
    check(
      'negativeControlHtmlTamperWithoutDescriptorFails',
      rawEn.content !== rawBefore && rawVerification.ok === false
        && rawVerification.failures.some((failure) => failure.code === 'file-hash-mismatch')
        && rawVerification.failures.some((failure) => failure.group === 'hash'),
      { failureCodes: [...new Set(rawVerification.failures.map((failure) => failure.code))] },
    );

    const tamperRecomputed = structuredClone(exportResult);
    const recomputedEn = tamperRecomputed.files.find((file) => file.name === 'en/index.html');
    const recomputedBefore = recomputedEn.content;
    recomputedEn.content = recomputedEn.content.replace('</title>', ' (tampered-recomputed)</title>');
    recomputedEn.sha256 = sha256String(recomputedEn.content);
    recomputedEn.bytes = Buffer.byteLength(recomputedEn.content, 'utf8');
    const recomputedVerification = verifyHelpStaticExport(tamperRecomputed);
    evidence.negativeControls.push({
      id: 'html-content-changed-own-descriptor-recomputed-manifest-stale',
      changed: recomputedEn.content !== recomputedBefore,
      ok: recomputedVerification.ok,
      failureCodes: [...new Set(recomputedVerification.failures.map((failure) => failure.code))],
      failedGroups: [...new Set(recomputedVerification.failures.map((failure) => failure.group))],
      failureCount: recomputedVerification.failures.length,
    });
    check(
      'negativeControlRecomputedDescriptorStaleManifestFails',
      recomputedEn.content !== recomputedBefore && recomputedVerification.ok === false
        && recomputedVerification.failures.some((failure) => failure.code === 'manifest-entry-mismatch')
        && recomputedVerification.failures.some((failure) => failure.group === 'hash'),
      { failureCodes: [...new Set(recomputedVerification.failures.map((failure) => failure.code))] },
    );
    check(
      'negativeControlsDidNotMutateLiveExport',
      verifyHelpStaticExport(exportResult).ok === true
        && filesByName.get('en/index.html').sha256 === sha256String(filesByName.get('en/index.html').content)
        && filesByName.get('ar/index.html').sha256 === sha256String(filesByName.get('ar/index.html').content),
    );

    // ---------------------------------------------------------------------
    // 2. Temp files + loopback-only allow-list HTTP server
    // ---------------------------------------------------------------------
    tempDir = mkdtempSync(path.join(tmpdir(), 'shall-help-static-browser-'));
    for (const file of exportResult.files) {
      if (file.name !== HELP_STATIC_MANIFEST_FILE && !/^[a-z]{2,3}(?:-[a-z0-9]{1,8})*\/index\.html$/.test(file.name)) {
        throw new Error(`unexpected export filename: ${file.name}`);
      }
      const destination = path.join(tempDir, ...file.name.split('/'));
      if (!destination.startsWith(tempDir + path.sep)) throw new Error(`unsafe export destination: ${file.name}`);
      mkdirSync(path.dirname(destination), { recursive: true });
      writeFileSync(destination, file.content, 'utf8');
    }
    const tempFilesOnDisk = readdirSync(tempDir, { recursive: true })
      .map((entry) => String(entry).split(path.sep).join('/'))
      .filter((entry) => entry === HELP_STATIC_MANIFEST_FILE || entry.endsWith('/index.html'))
      .sort();
    const diskChecks = exportResult.files.map((file) => {
      const onDisk = readFileSync(path.join(tempDir, ...file.name.split('/')));
      return {
        name: file.name,
        bytesMatch: onDisk.length === file.bytes,
        sha256Match: sha256Buffer(onDisk) === file.sha256,
        isFile: statSync(path.join(tempDir, ...file.name.split('/'))).isFile(),
      };
    });
    check(
      'tempExportContainsExactlyTheThreeExportedFiles',
      tempFilesOnDisk.join(',') === exportResult.files.map((file) => file.name).sort().join(','),
      { filesOnDisk: tempFilesOnDisk },
    );
    check(
      'tempExportFileBytesAndHashesMatchDescriptors',
      diskChecks.length === 3 && diskChecks.every((item) => item.bytesMatch && item.sha256Match && item.isFile),
      { checks: diskChecks },
    );

    const allowedFiles = new Map(exportResult.files.map((file) => [file.name, file]));
    let serverPhase = 'probe';
    const serverRequests = [];
    server = createServer((req, res) => {
      const entry = { phase: serverPhase, method: req.method, url: req.url, status: null, bytes: null };
      serverRequests.push(entry);
      let relative = '';
      try {
        relative = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname).replace(/^\/+/, '');
      } catch {
        entry.status = 400;
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Bad request');
        return;
      }
      const allowed = allowedFiles.get(relative);
      if (!allowed) {
        entry.status = 404;
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end('Not found');
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        entry.status = 405;
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end('Method not allowed');
        return;
      }
      let body;
      try {
        body = readFileSync(path.join(tempDir, ...relative.split('/')));
      } catch {
        entry.status = 500;
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end('Export file missing');
        return;
      }
      entry.status = 200;
      entry.bytes = body.length;
      res.writeHead(200, {
        'content-type': allowed.mediaType,
        'content-length': body.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const port = server.address().port;
    const origin = `http://127.0.0.1:${port}`;
    must('tempHttpServerBindsOnlyLoopbackOnEphemeralPort', port > 0 && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin), {
      origin,
    });

    // Node-side probes: the server serves the exported manifest and refuses a
    // non-export path. These are not browser requests; they are tagged 'probe'.
    const manifestFetch = await fetch(`${origin}/manifest.json`);
    const manifestFetchBody = await manifestFetch.text();
    const deniedFetch = await fetch(`${origin}/not-an-exported-file.txt`);
    const deniedBody = await deniedFetch.text();
    const serverProbe = {
      manifestStatus: manifestFetch.status,
      manifestBodyHashMatches: sha256String(manifestFetchBody) === manifestFile.sha256,
      unknownPathStatus: deniedFetch.status,
      unknownPathBody: deniedBody,
    };
    serverPhase = 'browser';
    check(
      'tempHttpServerServesExportedManifestAndRefusesUnknownPaths',
      serverProbe.manifestStatus === 200 && serverProbe.manifestBodyHashMatches
        && serverProbe.unknownPathStatus === 404,
      serverProbe,
    );

    // ---------------------------------------------------------------------
    // 3. Real headless Chromium
    // ---------------------------------------------------------------------
    browser = await playwright.chromium.launch({ headless: true });
    const browserVersion = await browser.version();
    const playwrightCoreVersion = createRequire(import.meta.url)('playwright-core/package.json').version;
    evidence.toolchain = {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      playwrightCore: playwrightCoreVersion,
      chromium: browserVersion,
      headless: true,
    };
    evidence.browser = { version: browserVersion, headless: true, launch: 'playwright chromium.launch({ headless: true })' };

    const network = {
      localRequests: [],
      externalAttempts: [],
      disallowedLocalRequests: [],
      routeErrors: [],
      blockedNonLocalCount: 0,
    };
    const routeHandler = async (route) => {
      try {
        const request = route.request();
        const rawUrl = request.url();
        let parsed;
        try {
          parsed = new URL(rawUrl);
        } catch {
          network.externalAttempts.push({ url: rawUrl, reason: 'unparseable-url' });
          network.blockedNonLocalCount += 1;
          await route.abort('blockedbyclient');
          return;
        }
        if (parsed.origin !== origin) {
          network.externalAttempts.push({
            url: rawUrl,
            method: request.method(),
            resourceType: request.resourceType(),
          });
          network.blockedNonLocalCount += 1;
          await route.abort('blockedbyclient');
          return;
        }
        const relative = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
        if (!allowedFiles.has(relative)) {
          network.disallowedLocalRequests.push({ path: parsed.pathname, resourceType: request.resourceType() });
          await route.abort('blockedbyclient');
          return;
        }
        network.localRequests.push({
          path: relative,
          search: parsed.search,
          method: request.method(),
          resourceType: request.resourceType(),
        });
        await route.continue();
      } catch (error) {
        network.routeErrors.push(String(error?.message ?? error).slice(0, 500));
        try { await route.abort('failed'); } catch { /* route may already be gone */ }
      }
    };

    const normalCspViolations = [];
    const dialogRecords = [];
    const instrumentPage = (page, scope) => {
      const record = { scope, phase: 'normal' };
      page.on('console', (message) => {
        if (message.type() === 'error') {
          const entry = { scope, phase: record.phase, text: message.text().slice(0, 1200) };
          (record.phase === 'probe' ? evidence.diagnostics.probeConsoleErrors : evidence.diagnostics.consoleErrors).push(entry);
        } else if (message.type() === 'warning') {
          evidence.diagnostics.consoleWarnings.push({ scope, phase: record.phase, text: message.text().slice(0, 600) });
        }
      });
      page.on('pageerror', (error) => {
        const entry = { scope, phase: record.phase, text: String(error?.message ?? error).slice(0, 1200) };
        (record.phase === 'probe' ? evidence.diagnostics.probePageErrors : evidence.diagnostics.pageErrors).push(entry);
      });
      page.on('dialog', async (dialog) => {
        dialogRecords.push({ scope, type: dialog.type(), message: dialog.message().slice(0, 400) });
        await dialog.dismiss().catch(() => {});
      });
      return record;
    };
    const collectCsp = async (page, scope) => {
      const violations = await page.evaluate(() => (Array.isArray(window.__cspViolations) ? window.__cspViolations.map((v) => ({ ...v })) : []));
      if (violations.length > 0) normalCspViolations.push({ scope, violations });
      return violations;
    };

    const screenshotInfo = [];
    const captureScreenshot = async (page, locale, formFactor, view) => {
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.waitForTimeout(50);
      const scrollY = await page.evaluate(() => window.scrollY);
      const file = `${SCREENSHOT_PREFIX}${locale}-${formFactor}.png`;
      const absolutePath = path.join(SCREENSHOT_DIR, file);
      await page.screenshot({ path: absolutePath, fullPage: false, animations: 'disabled' });
      const buffer = readFileSync(absolutePath);
      const relativeToRepo = path.relative(REPO_ROOT, absolutePath);
      const info = {
        file: relativeToRepo.startsWith('..') ? file : relativeToRepo.split(path.sep).join('/'),
        locale,
        formFactor,
        cssViewport: { width: view.width, height: view.height },
        deviceScaleFactor: view.deviceScaleFactor,
        width: buffer.readUInt32BE(16),
        height: buffer.readUInt32BE(20),
        bytes: buffer.length,
        sha256: sha256Buffer(buffer),
        pngSignature: buffer.subarray(0, 8).toString('hex'),
        scrollYAtCapture: scrollY,
      };
      evidence.screenshots.push(info);
      screenshotInfo.push(info);
      return info;
    };

    // Helper: load and inspect one locale page through the real DOM.
    const inspectLocale = async (page, locale) => {
      return page.evaluate((expectedLocale) => {
        const html = document.documentElement;
        const style = document.querySelector('style');
        const scripts = Array.from(document.scripts);
        const allAnchors = Array.from(document.querySelectorAll('a[href]'));
        const hrefs = allAnchors.map((anchor) => anchor.getAttribute('href') || '');
        const brokenAnchors = [];
        for (const href of new Set(hrefs)) {
          if (href.startsWith('#') && href.length > 1 && !document.getElementById(decodeURIComponent(href.slice(1)))) {
            brokenAnchors.push(href);
          }
        }
        const unexpectedHrefs = Array.from(new Set(hrefs.filter((href) => !href.startsWith('#')
          && !/^\.\.\/[a-z0-9-]+\/index\.html$/.test(href))));
        const tocLinks = Array.from(document.querySelectorAll('#toc .toc-group a[href^="#"]'));
        const buttons = Array.from(document.querySelectorAll('button'));
        const inputs = Array.from(document.querySelectorAll('input'));
        const searchInput = document.getElementById('help-search');
        const statusEl = document.getElementById('help-search-status');
        const clearEl = document.getElementById('help-search-clear');
        const contextualLinks = Array.from(document.querySelectorAll('#contextual-help-index a[href]'));
        const contextualSection = document.getElementById('contextual-help-index');
        const styleRuleCount = (() => {
          try {
            return Array.from(document.styleSheets).reduce((sum, sheet) => sum + sheet.cssRules.length, 0);
          } catch {
            return -1;
          }
        })();
        const storage = (() => {
          try {
            return { cookie: document.cookie, localStorage: localStorage.length, sessionStorage: sessionStorage.length };
          } catch {
            return { cookie: null, localStorage: null, sessionStorage: null };
          }
        })();
        return {
          localeRequested: expectedLocale,
          title: document.title,
          h1: (document.querySelector('h1')?.textContent || '').trim(),
          h1Count: document.querySelectorAll('h1').length,
          lang: html.lang,
          dir: html.dir,
          bodyDir: getComputedStyle(document.body).direction,
          tocDirection: document.querySelector('#toc') ? getComputedStyle(document.querySelector('#toc')).direction : null,
          bodySemantics: document.body.getAttribute('data-help-semantics'),
          bodyNoAction: document.body.getAttribute('data-help-no-action'),
          bodyInvokesDescribedAction: document.body.getAttribute('data-help-invokes-described-action'),
          readOnlyRegionCount: document.querySelectorAll('[data-help-semantics="read-only"]').length,
          mainTabindex: document.getElementById('main')?.getAttribute('tabindex') ?? null,
          mainAriaLabel: document.getElementById('main')?.getAttribute('aria-label') ?? null,
          skipLinkHref: document.querySelector('a.skip-link')?.getAttribute('href') ?? null,
          navLabelCount: document.querySelectorAll('nav[aria-label]').length,
          articles: document.querySelectorAll('article.help-article').length,
          tocLinks: tocLinks.length,
          tocUniqueHrefs: new Set(tocLinks.map((anchor) => anchor.getAttribute('href'))).size,
          tocGroups: document.querySelectorAll('#toc .toc-group').length,
          anchorCount: hrefs.filter((href) => href.startsWith('#')).length,
          brokenAnchors: brokenAnchors.slice(0, 10),
          unexpectedHrefs: unexpectedHrefs.slice(0, 10),
          linksWithTarget: document.querySelectorAll('a[target],a[download]').length,
          linkElements: document.querySelectorAll('link,iframe,object,embed,base').length,
          scriptCount: scripts.length,
          scriptSummary: scripts.map((script) => ({
            type: script.getAttribute('type') || '',
            id: script.id,
            hasSrc: script.hasAttribute('src'),
            chars: (script.textContent || '').length,
          })),
          scriptWithSrc: document.querySelectorAll('script[src]').length,
          styleTags: document.querySelectorAll('style').length,
          stylesheetCount: document.styleSheets.length,
          styleRuleCount,
          styleText: style?.textContent || '',
          executableScriptText: scripts.find((script) => script.getAttribute('type') !== 'application/json')?.textContent || '',
          csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') || '',
          inlineHandlerCount: Array.from(document.querySelectorAll('*')).reduce((sum, element) => sum
            + Array.from(element.attributes).filter((attribute) => /^on/i.test(attribute.name)).length, 0),
          styleAttributeCount: Array.from(document.querySelectorAll('*')).filter((element) => element.hasAttribute('style')).length,
          unsafeSchemeHrefs: hrefs.filter((href) => /^\s*(?:javascript|vbscript|data):/i.test(href)).slice(0, 5),
          productActionAttributeCount: document.querySelectorAll('[data-action],[data-command],[data-intent],[data-execute],[data-run]').length,
          roleButtonCount: document.querySelectorAll('[role="button"]').length,
          buttonCount: buttons.length,
          buttons: buttons.map((button) => ({
            type: button.getAttribute('type'),
            formId: button.form?.id ?? null,
            text: (button.textContent || '').trim(),
          })),
          forms: Array.from(document.forms).map((form) => ({
            id: form.id,
            role: form.getAttribute('role'),
            hasActionAttribute: form.hasAttribute('action'),
            hasAriaLabel: Boolean(form.getAttribute('aria-label')),
          })),
          inputs: inputs.map((input) => ({
            id: input.id,
            type: input.getAttribute('type'),
            name: input.getAttribute('name'),
            ariaDescribedBy: input.getAttribute('aria-describedby') || null,
          })),
          search: {
            inputPresent: Boolean(searchInput),
            inputType: searchInput?.getAttribute('type') ?? null,
            labelText: (document.querySelector('label[for="help-search"]')?.textContent || '').trim(),
            describedByResolves: Boolean(searchInput && document.getElementById(searchInput.getAttribute('aria-describedby') || '')),
            statusRole: statusEl?.getAttribute('role') ?? null,
            statusLive: statusEl?.getAttribute('aria-live') ?? null,
            initialStatus: (statusEl?.textContent || '').trim(),
            clearHidden: clearEl ? clearEl.hidden : null,
            resultCount: document.querySelectorAll('#help-search-results li').length,
          },
          contextualCount: contextualLinks.length,
          contextualAllReadOnly: contextualLinks.length > 0
            && contextualLinks.every((anchor) => anchor.getAttribute('data-help-readonly') === 'true'),
          contextualAllNoAction: contextualLinks.length > 0
            && contextualLinks.every((anchor) => anchor.getAttribute('data-help-no-action') === 'true'),
          contextualAllFragment: contextualLinks.length > 0
            && contextualLinks.every((anchor) => (anchor.getAttribute('href') || '').startsWith('#')),
          contextualAllResolve: contextualLinks.length > 0
            && contextualLinks.every((anchor) => Boolean(document.getElementById(decodeURIComponent((anchor.getAttribute('href') || '#').slice(1))))),
          contextualButtonsInside: contextualSection ? contextualSection.querySelectorAll('button,[role="button"]').length : -1,
          contextualSectionSemantics: contextualSection?.getAttribute('data-help-semantics') ?? null,
          contextualNoteLength: (contextualSection?.querySelector('p')?.textContent || '').trim().length,
          contextualFirstHref: contextualLinks[0]?.getAttribute('href') ?? null,
          contextualSampleIds: contextualLinks.slice(0, 3).map((anchor) => anchor.getAttribute('data-help-id')),
          errorRows: document.querySelectorAll('#error-code-index tbody tr').length,
          flagRows: document.querySelectorAll('#capability-index tbody tr').length,
          exampleCount: document.querySelectorAll('[data-example-id]').length,
          searchPanelRadius: document.querySelector('.search-panel') ? getComputedStyle(document.querySelector('.search-panel')).borderTopLeftRadius : null,
          scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
          localeLinks: Array.from(document.querySelectorAll('.locale-nav a')).map((anchor) => ({
            hreflang: anchor.getAttribute('hreflang'),
            lang: anchor.getAttribute('lang'),
            dir: anchor.getAttribute('dir'),
            current: anchor.getAttribute('aria-current'),
            href: anchor.getAttribute('href'),
          })),
          htmlCharset: document.characterSet,
          viewportMeta: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null,
          storage,
        };
      }, locale);
    };

    // Find the source benchmark cases for the named queries. This checks both
    // locales where the benchmark declares those queries (restore backup and
    // revoke device exist in en AND ar; the Arabic stop-agent query is ar).
    const namedBenchmarkCases = source.benchmark.queries
      .filter((entry) => NAMED_QUERIES.includes(entry.query))
      .map((entry) => ({ id: entry.id, locale: entry.locale, query: entry.query, expected: entry.expected[0] }));
    evidence.namedQuerySelection = {
      namedQueries: [...NAMED_QUERIES],
      cases: namedBenchmarkCases,
      coverage: {
        en: namedBenchmarkCases.filter((entry) => entry.locale === 'en').map((entry) => entry.query),
        ar: namedBenchmarkCases.filter((entry) => entry.locale === 'ar').map((entry) => entry.query),
      },
    };
    check(
      'namedBenchmarkQueriesCoverBothLocales',
      namedBenchmarkCases.length === 5
        && namedBenchmarkCases.some((entry) => entry.locale === 'en' && entry.query === 'restore backup')
        && namedBenchmarkCases.some((entry) => entry.locale === 'en' && entry.query === 'revoke device')
        && namedBenchmarkCases.some((entry) => entry.locale === 'ar' && entry.query === 'ازاي أوقف الوكيل؟')
        && namedBenchmarkCases.some((entry) => entry.locale === 'ar' && entry.query === 'restore backup')
        && namedBenchmarkCases.some((entry) => entry.locale === 'ar' && entry.query === 'revoke device'),
      evidence.namedQuerySelection,
    );

    // ---------------------------------------------------------------------
    // 4. Desktop context: en -> locale-switch link -> ar; CSP probe last.
    // ---------------------------------------------------------------------
    const desktopView = { width: 1440, height: 900, deviceScaleFactor: 1 };
    const desktopContext = await browser.newContext({
      viewport: { width: desktopView.width, height: desktopView.height },
      deviceScaleFactor: desktopView.deviceScaleFactor,
      colorScheme: 'light',
      locale: 'en-US',
      reducedMotion: 'no-preference',
    });
    await desktopContext.addInitScript(installCspCollector);
    await desktopContext.route('**/*', routeHandler);
    const desktopPage = await desktopContext.newPage();
    const desktopRecord = instrumentPage(desktopPage, 'desktop');

    const inspectAndCheckLocale = async (page, locale, info, contextLabel) => {
      const expectedDir = locale === 'ar' ? 'rtl' : 'ltr';
      check(`${contextLabel}-langDirBodyDirection`, info.lang === locale && info.dir === expectedDir
        && info.bodyDir === expectedDir && info.tocDirection === expectedDir, {
        lang: info.lang, dir: info.dir, bodyDir: info.bodyDir, tocDirection: info.tocDirection,
      });
      check(`${contextLabel}-titleH1OneHeading`, info.h1Count === 1 && info.h1.length > 0 && info.title === info.h1, {
        title: info.title, h1: info.h1, h1Count: info.h1Count,
      });
      check(`${contextLabel}-landmarksSemanticsAndSkipLink`, info.skipLinkHref === '#main' && info.mainTabindex === '-1'
        && Boolean(info.mainAriaLabel) && info.navLabelCount >= 2 && info.bodySemantics === 'read-only'
        && info.bodyNoAction === 'true' && info.bodyInvokesDescribedAction === 'false'
        && info.readOnlyRegionCount >= 2, {
        skipLinkHref: info.skipLinkHref,
        mainTabindex: info.mainTabindex,
        mainAriaLabel: info.mainAriaLabel,
        navLabelCount: info.navLabelCount,
        bodySemantics: info.bodySemantics,
        bodyNoAction: info.bodyNoAction,
        readOnlyRegionCount: info.readOnlyRegionCount,
      });
      check(`${contextLabel}-tocCompletenessAndResolvedAnchors`,
        info.articles === manifest.counts.articlesPerLocale[locale]
          && info.tocLinks === info.articles && info.tocUniqueHrefs === info.articles
          && info.tocGroups > 0 && info.brokenAnchors.length === 0, {
        articles: info.articles, tocLinks: info.tocLinks, tocUniqueHrefs: info.tocUniqueHrefs,
        tocGroups: info.tocGroups, brokenAnchors: info.brokenAnchors, anchorCount: info.anchorCount,
      });
      check(`${contextLabel}-noExternalOrActiveEmbeddedResources`, info.unexpectedHrefs.length === 0
        && info.linksWithTarget === 0 && info.linkElements === 0 && info.scriptWithSrc === 0
        && info.styleTags === 1 && info.inlineHandlerCount === 0 && info.styleAttributeCount === 0
        && info.unsafeSchemeHrefs.length === 0, {
        unexpectedHrefs: info.unexpectedHrefs, linksWithTarget: info.linksWithTarget,
        linkElements: info.linkElements, scriptWithSrc: info.scriptWithSrc, styleTags: info.styleTags,
        inlineHandlerCount: info.inlineHandlerCount, styleAttributeCount: info.styleAttributeCount,
        unsafeSchemeHrefs: info.unsafeSchemeHrefs,
      });
      check(`${contextLabel}-searchFormIsOnlyActionSurface`,
        info.buttonCount === 2 && info.buttons.every((button) => button.formId === 'help-search-form')
          && info.forms.length === 1 && info.forms[0].id === 'help-search-form' && info.forms[0].role === 'search'
          && info.forms[0].hasActionAttribute === false && info.forms[0].hasAriaLabel === true
          && info.roleButtonCount === 0 && info.productActionAttributeCount === 0
          && info.inputs.length === 1 && info.inputs[0].type === 'search', {
        buttons: info.buttons, forms: info.forms, roleButtonCount: info.roleButtonCount,
        productActionAttributeCount: info.productActionAttributeCount, inputs: info.inputs,
      });
      check(`${contextLabel}-searchHasLabelLiveStatusAndInitialState`,
        info.search.inputPresent && info.search.inputType === 'search' && info.search.labelText.length > 0
          && info.search.describedByResolves && info.search.statusRole === 'status'
          && info.search.statusLive === 'polite' && info.search.initialStatus.length > 0
          && info.search.resultCount === 0 && info.search.clearHidden === true, info.search);
      check(`${contextLabel}-styleAppliedAndReducedMotionRulesPresent`,
        info.stylesheetCount === 1 && info.styleRuleCount > 50 && info.searchPanelRadius === '10px'
          && info.scrollBehavior === 'smooth', {
        stylesheetCount: info.stylesheetCount, styleRuleCount: info.styleRuleCount,
        searchPanelRadius: info.searchPanelRadius, scrollBehavior: info.scrollBehavior,
      });
      const styleCspMatch = /(?:^|;)\s*style-src\s+'sha256-([A-Za-z0-9+/=]+)'/.exec(info.csp);
      const scriptCspMatch = /(?:^|;)\s*script-src\s+'sha256-([A-Za-z0-9+/=]+)'/.exec(info.csp);
      const expectedCsp = `default-src 'none'; script-src 'sha256-${sha256Base64(info.executableScriptText)}'; style-src 'sha256-${sha256Base64(info.styleText)}'; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'`;
      check(`${contextLabel}-cspMetaIsStrictAndHashesMatchRealDomText`,
        info.csp === expectedCsp
          && styleCspMatch?.[1] === sha256Base64(info.styleText)
          && scriptCspMatch?.[1] === sha256Base64(info.executableScriptText)
          && !/unsafe-inline|unsafe-eval|\*/i.test(info.csp), {
        csp: info.csp,
        styleHashMatches: styleCspMatch?.[1] === sha256Base64(info.styleText),
        scriptHashMatches: scriptCspMatch?.[1] === sha256Base64(info.executableScriptText),
        hasUnsafeSource: /unsafe-inline|unsafe-eval|\*/i.test(info.csp),
      });
      const executableScripts = info.scriptSummary.filter((script) => script.type !== 'application/json');
      const jsonScripts = info.scriptSummary.filter((script) => script.type === 'application/json');
      check(`${contextLabel}-scriptInventoryHasOneJsonIndexAndOneHashedInlineScript`,
        info.scriptCount === 2 && executableScripts.length === 1 && jsonScripts.length === 1
          && jsonScripts[0].id === 'help-search-index' && executableScripts[0].hasSrc === false
          && executableScripts[0].chars > 1000 && jsonScripts[0].chars > 1000, info.scriptSummary);
      check(`${contextLabel}-articlesErrorFlagsExamplesAndContextCounts`,
        info.articles === manifest.counts.articlesPerLocale[locale]
          && info.errorRows === manifest.counts.errorCodes && info.flagRows === manifest.counts.flags
          && info.exampleCount === manifest.counts.articlesPerLocale[locale]
          && info.contextualCount === source.interactiveEntries.length, {
        articles: info.articles, errorRows: info.errorRows, flagRows: info.flagRows,
        exampleCount: info.exampleCount, contextualCount: info.contextualCount,
        expectedContextual: source.interactiveEntries.length,
      });
      check(`${contextLabel}-contextualHelpIsReadOnlyPointers`, info.contextualAllReadOnly
        && info.contextualAllNoAction && info.contextualAllFragment && info.contextualAllResolve
        && info.contextualButtonsInside === 0 && info.contextualSectionSemantics === 'read-only'
        && info.contextualNoteLength > 0, {
        contextualAllReadOnly: info.contextualAllReadOnly,
        contextualAllNoAction: info.contextualAllNoAction,
        contextualAllFragment: info.contextualAllFragment,
        contextualAllResolve: info.contextualAllResolve,
        contextualButtonsInside: info.contextualButtonsInside,
        contextualSectionSemantics: info.contextualSectionSemantics,
        contextualNoteLength: info.contextualNoteLength,
        contextualSampleIds: info.contextualSampleIds,
      });
      check(`${contextLabel}-pageStorageAndCookiesAreEmpty`, info.storage.cookie === '' && info.storage.localStorage === 0
        && info.storage.sessionStorage === 0, info.storage);
      return expectedDir;
    };

    // --- en page load
    let response = await desktopPage.goto(`${origin}/en/index.html`, { waitUntil: 'load' });
    must('desktopEnHttpLoadStatus200', Boolean(response) && response.status() === 200, {
      status: response?.status() ?? null,
      urlPath: new URL(desktopPage.url()).pathname,
    });
    const enInfo = await inspectLocale(desktopPage, 'en');
    await inspectAndCheckLocale(desktopPage, 'en', enInfo, 'desktop-en');
    check('desktopEnH1IsEnglishChrome', enInfo.h1 === 'Help Center' && enInfo.title === 'Help Center', {
      h1: enInfo.h1, title: enInfo.title,
    });
    const enLocaleLinkCheck = (() => {
      const arLink = enInfo.localeLinks.find((link) => link.hreflang === 'ar');
      const enLink = enInfo.localeLinks.find((link) => link.hreflang === 'en');
      return arLink?.lang === 'ar' && arLink?.dir === 'rtl' && arLink?.href === '../ar/index.html'
        && arLink?.current === null && enLink?.current === 'page';
    })();
    check('desktopEnLocaleSwitchLinkCarriesArabicLangAndRtl', enLocaleLinkCheck, { localeLinks: enInfo.localeLinks });

    // TOC click -> in-page anchor navigation.
    await desktopPage.locator('#toc a[href="#backup-restore"]').first().click();
    const tocWait = await desktopPage.waitForFunction(() => {
      const target = document.getElementById('backup-restore');
      if (!target || location.hash !== '#backup-restore') return false;
      const rect = target.getBoundingClientRect();
      return rect.top >= 0 && rect.top < 40;
    }, null, { timeout: 5000 }).then(() => true).catch(() => false);
    const tocResult = await desktopPage.evaluate(() => {
      const target = document.getElementById('backup-restore');
      const rect = target?.getBoundingClientRect();
      return {
        hash: location.hash,
        targetId: document.querySelector(':target')?.id ?? null,
        top: rect ? Math.round(rect.top) : null,
        scrollY: Math.round(window.scrollY),
        visible: Boolean(target && rect && rect.top >= 0 && rect.top < window.innerHeight),
      };
    });
    evidence.navigation = { tocClick: { locale: 'en', slug: 'backup-restore', waited: tocWait, ...tocResult } };
    check('desktopEnTocClickNavigatesToArticleAnchorAndScrolls', tocWait
      && tocResult.hash === '#backup-restore' && tocResult.targetId === 'backup-restore'
      && tocResult.visible === true, tocResult);

    // Deep link to an exact `slug#section` anchor.
    await desktopPage.goto(`${origin}/en/index.html#backup-restore#restore`, { waitUntil: 'load' });
    const deepWaitEn = await desktopPage.waitForFunction(() => {
      const target = document.getElementById('backup-restore#restore');
      if (!target || location.hash !== '#backup-restore#restore') return false;
      const rect = target.getBoundingClientRect();
      return rect.top >= 0 && rect.top < 40;
    }, null, { timeout: 5000 }).then(() => true).catch(() => false);
    const deepEn = await desktopPage.evaluate(() => {
      const target = document.getElementById('backup-restore#restore');
      const rect = target?.getBoundingClientRect();
      return {
        hash: location.hash,
        targetId: document.querySelector(':target')?.id ?? null,
        dataDeepLink: target?.getAttribute('data-help-deep-link') ?? null,
        dataAnchor: target?.getAttribute('data-help-anchor') ?? null,
        top: rect ? Math.round(rect.top) : null,
        scrollY: Math.round(window.scrollY),
        visible: Boolean(target && rect && rect.top >= 0 && rect.top < window.innerHeight),
        heading: (target?.querySelector('h3')?.textContent || '').trim(),
      };
    });
    if (evidence.navigation) evidence.navigation.deepLinkEn = { slug: 'backup-restore#restore', waited: deepWaitEn, ...deepEn };
    check('desktopEnDeepLinkOpensExactSlugSectionAnchor', deepWaitEn
      && deepEn.targetId === 'backup-restore#restore'
      && deepEn.dataDeepLink === 'backup-restore#restore'
      && deepEn.dataAnchor === 'restore' && deepEn.visible === true && deepEn.scrollY > 0, deepEn);

    // Contextual `?` link click is hash-only and read-only: no submit, marker intact.
    await desktopPage.evaluate(() => {
      window.__v10ReadOnlyMarker = 'readonly-marker';
      window.__v10ReadOnlySubmits = 0;
      document.addEventListener('submit', () => { window.__v10ReadOnlySubmits += 1; }, true);
    });
    const contextualFirstEn = enInfo.contextualFirstHref;
    await desktopPage.locator('#contextual-help-index a').first().click();
    await desktopPage.waitForFunction((expectedHash) => location.hash === expectedHash, contextualFirstEn, { timeout: 3000 }).catch(() => {});
    const contextualEn = await desktopPage.evaluate((expectedHash) => ({
      expectedHash,
      hash: location.hash,
      marker: window.__v10ReadOnlyMarker,
      submits: window.__v10ReadOnlySubmits,
      targetId: document.querySelector(':target')?.id ?? null,
      sameDocument: performance.getEntriesByType('navigation').length === 1,
      urlPath: location.pathname,
    }), contextualFirstEn);
    if (evidence.navigation) evidence.navigation.contextualClickEn = { waitedForHash: contextualEn.hash === contextualFirstEn, ...contextualEn };
    check('desktopEnContextualQuestionLinkIsReadOnlyHashOnly', contextualEn.hash === contextualFirstEn
      && contextualEn.targetId === decodeURIComponent(contextualFirstEn.slice(1))
      && contextualEn.marker === 'readonly-marker' && contextualEn.submits === 0
      && contextualEn.sameDocument === true && contextualEn.urlPath === '/en/index.html', contextualEn);

    // --- English local search over the text input
    await desktopPage.goto(`${origin}/en/index.html`, { waitUntil: 'load' });
    await desktopPage.evaluate(() => {
      window.__v10SearchMarker = 'en-search-marker';
      window.__v10SubmitProbe = [];
      document.addEventListener('submit', (event) => {
        window.__v10SubmitProbe.push({
          defaultPrevented: event.defaultPrevented,
          formId: event.target?.id ?? null,
        });
      });
    });
    const runSearchCases = async (page, locale, marker) => {
      const localeCases = namedBenchmarkCases.filter((entry) => entry.locale === locale);
      const initialPath = await page.evaluate(() => `${location.pathname}${location.search}${location.hash}`);
      const initialStatus = await page.evaluate(() => (document.getElementById('help-search-status')?.textContent || '').trim());
      for (let index = 0; index < localeCases.length; index += 1) {
        const entry = localeCases[index];
        const beforeRequests = network.localRequests.length;
        await page.locator('#help-search').fill(entry.query);
        const gotResults = await page.waitForFunction(() => document.querySelectorAll('#help-search-results li').length > 0, null, { timeout: 4000 })
          .then(() => true).catch(() => false);
        const afterFill = await page.evaluate(({ query }) => {
          const input = document.getElementById('help-search');
          const status = document.getElementById('help-search-status');
          const items = Array.from(document.querySelectorAll('#help-search-results li')).map((item) => {
            const anchor = item.querySelector('a.result-title');
            return {
              title: (anchor?.textContent || '').trim(),
              href: anchor?.getAttribute('href') ?? null,
              snippet: (item.querySelector('.snippet')?.textContent || '').trim().slice(0, 240),
            };
          });
          const brokenResultTargets = items.filter((item) => !(item.href || '').startsWith('#')
            || !document.getElementById(decodeURIComponent((item.href || '#').slice(1))));
          return {
            query,
            inputValue: input?.value ?? null,
            status: (status?.textContent || '').trim(),
            items,
            itemCount: items.length,
            brokenResultTargets: brokenResultTargets.length,
            localPath: `${location.pathname}${location.search}${location.hash}`,
            marker: window.__v10SearchMarker ?? null,
            navigationEntries: performance.getEntriesByType('navigation').length,
            clearHidden: document.getElementById('help-search-clear')?.hidden ?? null,
            activeId: document.activeElement?.id ?? null,
          };
        }, { query: entry.query });
        const firstHref = afterFill.items[0]?.href ?? null;
        const firstSlug = firstHref && firstHref.startsWith('#') ? firstHref.slice(1).split('#')[0] : null;
        const matched = gotResults && afterFill.itemCount > 0 && firstSlug === entry.expected;
        check(`search-${locale}-case-${index + 1}-firstResultMatchesExpectedArticle`, matched, {
          caseId: entry.id,
          query: entry.query,
          expectedSlug: entry.expected,
          firstHref,
          firstTitle: afterFill.items[0]?.title ?? null,
          topResults: afterFill.items.slice(0, 3).map((item) => ({ href: item.href, title: item.title })),
          itemCount: afterFill.itemCount,
        });
        check(`search-${locale}-case-${index + 1}-typingReturnedResultsWithoutNavigation`,
          afterFill.inputValue === entry.query && afterFill.itemCount > 0
            && afterFill.status.length > 0 && afterFill.status !== initialStatus
            && afterFill.localPath === initialPath && afterFill.marker === marker
            && afterFill.navigationEntries === 1 && afterFill.brokenResultTargets === 0
            && afterFill.clearHidden === false
            && network.localRequests.length === beforeRequests, {
          inputValue: afterFill.inputValue,
          status: afterFill.status,
          itemCount: afterFill.itemCount,
          localPath: afterFill.localPath,
          initialPath,
          markerIntact: afterFill.marker === marker,
          navigationEntries: afterFill.navigationEntries,
          brokenResultTargets: afterFill.brokenResultTargets,
          clearHidden: afterFill.clearHidden,
          requestsBefore: beforeRequests,
          requestsAfterFill: network.localRequests.length,
        });

        const requestsBeforeEnter = network.localRequests.length;
        await page.locator('#help-search').press('Enter');
        await page.waitForTimeout(120);
        const afterEnter = await page.evaluate(() => ({
          localPath: `${location.pathname}${location.search}${location.hash}`,
          marker: window.__v10SearchMarker ?? null,
          value: document.getElementById('help-search')?.value ?? null,
          itemCount: document.querySelectorAll('#help-search-results li').length,
          navigationEntries: performance.getEntriesByType('navigation').length,
        }));
        check(`search-${locale}-case-${index + 1}-enterSubmitPreventedNoNavigation`,
          afterEnter.localPath === initialPath && afterEnter.marker === marker
            && afterEnter.value === entry.query && afterEnter.itemCount > 0
            && afterEnter.navigationEntries === 1 && network.localRequests.length === requestsBeforeEnter, {
          localPath: afterEnter.localPath,
          initialPath,
          markerIntact: afterEnter.marker === marker,
          inputValue: afterEnter.value,
          itemCount: afterEnter.itemCount,
          requestsBefore: requestsBeforeEnter,
          requestsAfter: network.localRequests.length,
        });

        evidence.namedQueryResults.push({
          locale,
          caseId: entry.id,
          query: entry.query,
          expectedArticle: entry.expected,
          firstHref,
          firstTitle: afterFill.items[0]?.title ?? null,
          resultCount: afterFill.itemCount,
          status: afterFill.status,
          matchedFirstResult: matched,
          typingProducedResults: gotResults,
          typingNavigated: afterFill.localPath !== initialPath || afterFill.marker !== marker,
          enterNavigated: afterEnter.localPath !== initialPath || afterEnter.marker !== marker,
          resultTargetsResolve: afterFill.brokenResultTargets === 0,
        });
      }
      const submitProbe = await page.evaluate(() => Array.isArray(window.__v10SubmitProbe) ? window.__v10SubmitProbe.map((entry) => ({ ...entry })) : []);
      check(`search-${locale}-allSubmitEventsWerePrevented`, submitProbe.length === localeCases.length
        && submitProbe.every((entry) => entry.defaultPrevented === true && entry.formId === 'help-search-form'), {
        submitProbe,
        expectedSubmitCount: localeCases.length,
      });

      // Clear button returns focus to input, empties results and restores prompt.
      await page.locator('#help-search-clear').click();
      const cleared = await page.evaluate(() => ({
        value: document.getElementById('help-search')?.value ?? null,
        itemCount: document.querySelectorAll('#help-search-results li').length,
        status: (document.getElementById('help-search-status')?.textContent || '').trim(),
        activeId: document.activeElement?.id ?? null,
        clearHidden: document.getElementById('help-search-clear')?.hidden ?? null,
      }));
      check(`search-${locale}-clearButtonResetsAndReturnsFocus`, cleared.value === ''
        && cleared.itemCount === 0 && cleared.status === initialStatus
        && cleared.activeId === 'help-search' && cleared.clearHidden === true, cleared);

      // Escape in the text input clears query/results and keeps focus there.
      await page.locator('#help-search').fill('restore backup');
      await page.waitForFunction(() => document.querySelectorAll('#help-search-results li').length > 0, null, { timeout: 4000 }).catch(() => {});
      await page.locator('#help-search').press('Escape');
      const escaped = await page.evaluate(() => ({
        value: document.getElementById('help-search')?.value ?? null,
        itemCount: document.querySelectorAll('#help-search-results li').length,
        status: (document.getElementById('help-search-status')?.textContent || '').trim(),
        activeId: document.activeElement?.id ?? null,
      }));
      check(`search-${locale}-escapeClearsInputAndResultsKeepsFocus`, escaped.value === ''
        && escaped.itemCount === 0 && escaped.status === initialStatus
        && escaped.activeId === 'help-search', escaped);

      // After all search interactions the document/storage identity is unchanged.
      const afterSearch = await page.evaluate(() => {
        let storage;
        try { storage = { cookie: document.cookie, localStorage: localStorage.length, sessionStorage: sessionStorage.length }; }
        catch { storage = { cookie: null, localStorage: null, sessionStorage: null }; }
        return {
          marker: window.__v10SearchMarker ?? null,
          navigationEntries: performance.getEntriesByType('navigation').length,
          localPath: `${location.pathname}${location.search}${location.hash}`,
          storage,
          buttonsOutsideSearchForm: Array.from(document.querySelectorAll('button')).filter((button) => button.form?.id !== 'help-search-form').length,
          navigationEntriesAfter: performance.getEntriesByType('navigation').length,
        };
      });
      check(`search-${locale}-neverNavigatedAndLeftNoStorageState`, afterSearch.marker === marker
        && afterSearch.navigationEntries === 1 && afterSearch.localPath === initialPath
        && afterSearch.storage.cookie === '' && afterSearch.storage.localStorage === 0
        && afterSearch.storage.sessionStorage === 0 && afterSearch.buttonsOutsideSearchForm === 0, {
        ...afterSearch,
        initialPath,
      });
      return { initialPath, marker };
    };

    await runSearchCases(desktopPage, 'en', 'en-search-marker');

    // Keyboard focus: first Tab lands on the skip link with focus-visible
    // outline; Enter activates #main and focuses the main landmark.
    await desktopPage.goto(`${origin}/en/index.html`, { waitUntil: 'load' });
    await desktopPage.keyboard.press('Tab');
    const firstTab = await desktopPage.evaluate(() => {
      const active = document.activeElement;
      const style = getComputedStyle(active);
      return {
        tag: active?.tagName ?? null,
        className: active?.className ?? null,
        href: active?.getAttribute?.('href') ?? null,
        focusVisible: active?.matches?.(':focus-visible') ?? false,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        text: (active?.textContent || '').trim().slice(0, 80),
      };
    });
    await desktopPage.keyboard.press('Enter');
    await desktopPage.waitForTimeout(120);
    const skipResult = await desktopPage.evaluate(() => ({
      hash: location.hash,
      activeTag: document.activeElement?.tagName ?? null,
      activeId: document.activeElement?.id ?? null,
    }));
    evidence.a11y = { keyboard: { firstTab, skipLinkEnter: skipResult } };
    check('keyboardFirstTabFocusesSkipLinkWithFocusVisibleOutline',
      firstTab.tag === 'A' && String(firstTab.className).includes('skip-link') && firstTab.href === '#main'
        && firstTab.focusVisible === true && firstTab.outlineStyle === 'solid' && firstTab.outlineWidth === '3px', firstTab);
    check('keyboardSkipLinkEnterNavigatesToAndFocusesMain', skipResult.hash === '#main'
      && skipResult.activeId === 'main' && skipResult.activeTag === 'MAIN', skipResult);

    // Reduced-motion media query must flip smooth scrolling off.
    await desktopPage.emulateMedia({ reducedMotion: 'no-preference' });
    const motionBefore = await desktopPage.evaluate(() => ({
      mediaMatches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
    }));
    await desktopPage.emulateMedia({ reducedMotion: 'reduce' });
    const motionAfter = await desktopPage.evaluate(() => ({
      mediaMatches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
      cssRulePresent: Array.from(document.styleSheets).some((sheet) => {
        try { return Array.from(sheet.cssRules).some((rule) => rule.cssText.includes('prefers-reduced-motion')); }
        catch { return false; }
      }),
    }));
    await desktopPage.emulateMedia({ reducedMotion: 'no-preference' });
    evidence.a11y.reducedMotion = { before: motionBefore, after: motionAfter };
    check('reducedMotionCssDisablesSmoothScrolling', motionBefore.mediaMatches === false
      && motionBefore.scrollBehavior === 'smooth' && motionAfter.mediaMatches === true
      && motionAfter.scrollBehavior === 'auto' && motionAfter.cssRulePresent === true, evidence.a11y.reducedMotion);

    // Screenshot en desktop at top; CSP snapshot before switching locale.
    await desktopPage.goto(`${origin}/en/index.html`, { waitUntil: 'load' });
    const cspEnNormal = await collectCsp(desktopPage, 'desktop-en');
    check('desktopEnNoCspViolationsDuringNormalInteractions', cspEnNormal.length === 0, { violations: cspEnNormal });
    const enShot = await captureScreenshot(desktopPage, 'en', 'desktop', desktopView);
    check('screenshotEnDesktopIsRealViewportPng', enShot.pngSignature === '89504e470d0a1a0a'
      && enShot.width === desktopView.width && enShot.height === desktopView.height
      && enShot.bytes > 1000 && enShot.scrollYAtCapture === 0, enShot);

    // Locale switch through the real link, en -> ar.
    await Promise.all([
      desktopPage.waitForURL(/\/ar\/index\.html$/, { waitUntil: 'load' }),
      desktopPage.locator('.locale-nav a[hreflang="ar"]').click(),
    ]);
    const afterSwitch = { path: new URL(desktopPage.url()).pathname };
    check('desktopLocaleSwitchLinkNavigatesToArabicPage', afterSwitch.path === '/ar/index.html', afterSwitch);
    const arInfo = await inspectLocale(desktopPage, 'ar');
    await inspectAndCheckLocale(desktopPage, 'ar', arInfo, 'desktop-ar');
    check('desktopArH1AndTitleAreArabicAndDifferFromEnglish', /[\u0600-\u06FF]/.test(arInfo.h1)
      && arInfo.title === arInfo.h1 && arInfo.h1 !== enInfo.h1, { h1: arInfo.h1, title: arInfo.title });
    const arLocaleLinkCheck = (() => {
      const enLink = arInfo.localeLinks.find((link) => link.hreflang === 'en');
      const arLink = arInfo.localeLinks.find((link) => link.hreflang === 'ar');
      return enLink?.lang === 'en' && enLink?.dir === 'ltr' && enLink?.href === '../en/index.html'
        && enLink?.current === null && arLink?.current === 'page';
    })();
    check('desktopArLocaleSwitchLinkCarriesEnglishLangAndLtr', arLocaleLinkCheck, { localeLinks: arInfo.localeLinks });

    // Arabic TOC click + deep link.
    await desktopPage.locator('#toc a[href="#emergency-stop"]').first().click();
    const tocWaitAr = await desktopPage.waitForFunction(() => {
      const target = document.getElementById('emergency-stop');
      if (!target || location.hash !== '#emergency-stop') return false;
      const rect = target.getBoundingClientRect();
      return rect.top >= 0 && rect.top < 40;
    }, null, { timeout: 5000 }).then(() => true).catch(() => false);
    const tocAr = await desktopPage.evaluate(() => {
      const target = document.getElementById('emergency-stop');
      const rect = target?.getBoundingClientRect();
      return {
        hash: location.hash,
        targetId: document.querySelector(':target')?.id ?? null,
        top: rect ? Math.round(rect.top) : null,
        scrollY: Math.round(window.scrollY),
        visible: Boolean(target && rect && rect.top >= 0 && rect.top < window.innerHeight),
      };
    });
    if (evidence.navigation) evidence.navigation.tocClickAr = { locale: 'ar', slug: 'emergency-stop', waited: tocWaitAr, ...tocAr };
    check('desktopArTocClickNavigatesToArticleAnchorAndScrolls', tocWaitAr
      && tocAr.hash === '#emergency-stop' && tocAr.targetId === 'emergency-stop' && tocAr.visible === true, tocAr);

    await desktopPage.goto(`${origin}/ar/index.html#emergency-stop#what`, { waitUntil: 'load' });
    const deepWaitAr = await desktopPage.waitForFunction(() => {
      const target = document.getElementById('emergency-stop#what');
      if (!target || location.hash !== '#emergency-stop#what') return false;
      const rect = target.getBoundingClientRect();
      return rect.top >= 0 && rect.top < 40;
    }, null, { timeout: 5000 }).then(() => true).catch(() => false);
    const deepAr = await desktopPage.evaluate(() => {
      const target = document.getElementById('emergency-stop#what');
      const rect = target?.getBoundingClientRect();
      return {
        hash: location.hash,
        targetId: document.querySelector(':target')?.id ?? null,
        dataDeepLink: target?.getAttribute('data-help-deep-link') ?? null,
        dataAnchor: target?.getAttribute('data-help-anchor') ?? null,
        top: rect ? Math.round(rect.top) : null,
        scrollY: Math.round(window.scrollY),
        visible: Boolean(target && rect && rect.top >= 0 && rect.top < window.innerHeight),
      };
    });
    if (evidence.navigation) evidence.navigation.deepLinkAr = { slug: 'emergency-stop#what', waited: deepWaitAr, ...deepAr };
    check('desktopArDeepLinkOpensExactSlugSectionAnchor', deepWaitAr
      && deepAr.targetId === 'emergency-stop#what'
      && deepAr.dataDeepLink === 'emergency-stop#what'
      && deepAr.dataAnchor === 'what' && deepAr.visible === true && deepAr.scrollY > 0, deepAr);

    // Arabic search over the text input.
    await desktopPage.goto(`${origin}/ar/index.html`, { waitUntil: 'load' });
    await desktopPage.evaluate(() => {
      window.__v10SearchMarker = 'ar-search-marker';
      window.__v10SubmitProbe = [];
      document.addEventListener('submit', (event) => {
        window.__v10SubmitProbe.push({
          defaultPrevented: event.defaultPrevented,
          formId: event.target?.id ?? null,
        });
      });
    });
    await runSearchCases(desktopPage, 'ar', 'ar-search-marker');

    // Arabic screenshot at top, normal CSP check, then the deliberate CSP probe.
    await desktopPage.goto(`${origin}/ar/index.html`, { waitUntil: 'load' });
    const cspArNormal = await collectCsp(desktopPage, 'desktop-ar');
    check('desktopArNoCspViolationsDuringNormalInteractions', cspArNormal.length === 0, { violations: cspArNormal });
    const arShot = await captureScreenshot(desktopPage, 'ar', 'desktop', desktopView);
    check('screenshotArDesktopIsRealViewportPng', arShot.pngSignature === '89504e470d0a1a0a'
      && arShot.width === desktopView.width && arShot.height === desktopView.height
      && arShot.bytes > 1000 && arShot.scrollYAtCapture === 0, arShot);

    // CSP enforcement probe: an un-hashed inline script added after all normal
    // checks must NOT execute and must raise exactly an enforced violation.
    await desktopPage.evaluate(() => { window.__cspViolations.length = 0; });
    desktopRecord.phase = 'probe';
    const cspProbe = await desktopPage.evaluate(async () => {
      const probe = document.createElement('script');
      probe.textContent = 'window.__v10UnhashedInlineProbe = "ran";';
      document.head.appendChild(probe);
      await new Promise((resolve) => setTimeout(resolve, 120));
      const ran = window.__v10UnhashedInlineProbe === 'yes';
      probe.remove();
      return { ran, violations: window.__cspViolations.map((v) => ({ ...v })) };
    });
    await desktopPage.waitForTimeout(80);
    evidence.csp.probe = {
      description: 'appended an un-hashed inline <script> after all normal checks; must be blocked and raise securitypolicyviolation',
      ...cspProbe,
    };
    check('cspBlocksUnhashedInlineScriptProbeWithoutExecution', cspProbe.ran === false
      && cspProbe.violations.length >= 1
      && cspProbe.violations.some((violation) => String(violation.effectiveDirective || violation.violatedDirective).includes('script-src')
        && violation.disposition === 'enforce'), cspProbe);
    check('cspProbeWasRecordedSeparatelyAsExpectedConsoleError',
      evidence.diagnostics.probeConsoleErrors.length >= 1
        && evidence.diagnostics.consoleErrors.every((entry) => entry.phase === 'normal'), {
        probeConsoleErrorCount: evidence.diagnostics.probeConsoleErrors.length,
        probeConsoleErrors: evidence.diagnostics.probeConsoleErrors.slice(0, 2),
      });
    desktopRecord.phase = 'normal';
    await desktopContext.close();

    // ---------------------------------------------------------------------
    // 5. XSS escaping boundary (browser DOM stays text, no script execution)
    // ---------------------------------------------------------------------
    const hostile = '<img src=x onerror="window.__xssExecuted=1"> & "quoted" \'single\' </script>';
    const escapedHostile = escapeHtml(hostile);
    check('xssEscapeHtmlEscapesTagsQuotesAndScriptClose', !/[<>]/.test(escapedHostile)
      && escapedHostile.includes('&lt;img') && escapedHostile.includes('&amp;')
      && escapedHostile.includes('&quot;') && escapedHostile.includes('&#39;'), {
      inputSample: hostile,
      escapedSample: escapedHostile,
    });
    const xssContext = await browser.newContext({ viewport: { width: 800, height: 600 } });
    await xssContext.addInitScript(installCspCollector);
    await xssContext.route('**/*', routeHandler);
    const xssDocPage = await xssContext.newPage();
    instrumentPage(xssDocPage, 'xss-probe');
    await xssDocPage.setContent(`<!doctype html><title>escape probe</title><body><div id="host">${escapedHostile}</div></body>`);
    const xssDom = await xssDocPage.evaluate(() => ({
      hostText: document.getElementById('host')?.textContent ?? null,
      hostChildren: document.getElementById('host')?.children.length ?? null,
      imgCount: document.querySelectorAll('#host img').length,
      scriptCount: document.querySelectorAll('#host script').length,
      xssFlag: window.__xssExecuted ?? null,
    }));
    check('xssEscapedStringsRenderAsTextNotElementsOrExecutedScript', xssDom.hostChildren === 0
      && xssDom.imgCount === 0 && xssDom.scriptCount === 0 && xssDom.xssFlag === null
      && xssDom.hostText === hostile, xssDom);

    // Stronger probe: put hostile title/heading/body/alias text into a synthetic
    // copy of the real source, render it through helpStaticRenderer, then load
    // the rendered HTML in Chromium and prove it is text, not DOM elements, and
    // no injected script executed (the page CSP stays intact too).
    const hostilePayload = '<img src=x onerror="window.__xssExecuted=1"> & "quoted" \'single\' </script><script>window.__xssExecuted=2</script>';
    const hostileSource = structuredClone(source);
    const hostileArticle = hostileSource.articles[0];
    hostileArticle.locales.en.title = hostilePayload;
    hostileArticle.locales.en.headings[0] = hostilePayload;
    hostileArticle.locales.en.body[0].heading = hostilePayload;
    hostileArticle.locales.en.body[0].text = hostilePayload;
    hostileArticle.aliases.en = [hostilePayload];
    const hostileExport = renderHelpStaticSite(hostileSource);
    const hostileHtml = hostileExport.files.find((file) => file.name === 'en/index.html').content;
    const hostileRenderInfo = {
      ok: hostileExport.validation.ok === true,
      rendererValid: hostileExport.validation.valid === true,
      htmlHasRawImgTag: hostileHtml.includes('<img src=x'),
      htmlHasEscapedImg: hostileHtml.includes('&lt;img src=x'),
      htmlHasEscapedScriptClose: hostileHtml.includes('&lt;/script&gt;'),
    };
    check('xssHostileSyntheticSourceRendersAndPassesValidation', hostileRenderInfo.ok
      && hostileRenderInfo.rendererValid === true && hostileRenderInfo.htmlHasRawImgTag === false
      && hostileRenderInfo.htmlHasEscapedImg === true, hostileRenderInfo);
    await xssDocPage.setContent(hostileHtml, { waitUntil: 'load' });
    const hostileDom = await xssDocPage.evaluate((articleId) => {
      const article = document.querySelector(`article[data-help-article="${articleId}"]`);
      return {
        articleId,
        firstArticleHeading: article?.querySelector('h2')?.textContent ?? null,
        firstSectionText: article?.querySelector('.section-text')?.textContent ?? null,
        articleImgOrEmbedCount: document.querySelectorAll('article img, article svg, article iframe, article object, article embed').length,
        articleScriptCount: document.querySelectorAll('article script').length,
        scriptCount: document.scripts.length,
        jsonIndexCount: document.querySelectorAll('script[type="application/json"]').length,
        executableScriptCount: Array.from(document.scripts).filter((script) => script.type !== 'application/json').length,
        xssExecuted: window.__xssExecuted ?? null,
        styleSheets: document.styleSheets.length,
        cspViolations: Array.isArray(window.__cspViolations) ? window.__cspViolations.map((v) => ({ ...v })) : null,
      };
    }, hostileArticle.id);
    evidence.xss = { payload: hostilePayload, escapedHtmlSample: escapedHostile, renderedSource: hostileRenderInfo, dom: hostileDom };
    check('xssHostileRenderedDocumentKeepsPayloadAsTextAndExecutesNothing',
      hostileDom.firstArticleHeading === hostilePayload
        && hostileDom.firstSectionText === hostilePayload
        && hostileDom.articleImgOrEmbedCount === 0 && hostileDom.articleScriptCount === 0
        && hostileDom.scriptCount === 2 && hostileDom.jsonIndexCount === 1 && hostileDom.executableScriptCount === 1
        && hostileDom.xssExecuted === null && hostileDom.styleSheets >= 1
        && Array.isArray(hostileDom.cspViolations) && hostileDom.cspViolations.length === 0, hostileDom);
    await xssContext.close();

    // ---------------------------------------------------------------------
    // 6. Mobile 390x844: no horizontal overflow, cards CSS, screenshots
    // ---------------------------------------------------------------------
    evidence.responsive = { viewport: { width: 390, height: 844, deviceScaleFactor: 2 }, locales: {} };
    for (const locale of ['en', 'ar']) {
      const view = { width: 390, height: 844, deviceScaleFactor: 2 };
      const mobileContext = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        deviceScaleFactor: view.deviceScaleFactor,
        isMobile: true,
        hasTouch: true,
        colorScheme: 'light',
        locale: locale === 'ar' ? 'ar-AE' : 'en-US',
      });
      await mobileContext.addInitScript(installCspCollector);
      await mobileContext.route('**/*', routeHandler);
      const mobilePage = await mobileContext.newPage();
      instrumentPage(mobilePage, `mobile-${locale}`);
      const mobileResponse = await mobilePage.goto(`${origin}/${locale}/index.html`, { waitUntil: 'load' });
      must(`mobile-${locale}-httpLoadStatus200`, Boolean(mobileResponse) && mobileResponse.status() === 200, {
        status: mobileResponse?.status() ?? null,
        path: new URL(mobilePage.url()).pathname,
      });
      const mobile = await mobilePage.evaluate(() => {
        const width = window.innerWidth;
        const html = document.documentElement;
        const offenders = Array.from(document.querySelectorAll('body *')).filter((element) => {
          const rect = element.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          return rect.right > width + 1 || rect.left < -1;
        }).slice(0, 10).map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            tag: element.tagName,
            id: element.id,
            className: String(element.className || '').slice(0, 80),
            left: Math.round(rect.left),
            right: Math.round(rect.right),
          };
        });
        const table = document.querySelector('.index-table');
        const thead = table?.querySelector('thead');
        const firstRow = table?.querySelector('tbody tr');
        return {
          innerWidth: width,
          htmlClientWidth: html.clientWidth,
          htmlScrollWidth: html.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          scrollingElementTag: document.scrollingElement?.tagName ?? null,
          offenders,
          mediaNarrowMatches: window.matchMedia('(max-width: 42rem)').matches,
          tableDisplay: table ? getComputedStyle(table).display : null,
          theadPosition: thead ? getComputedStyle(thead).position : null,
          rowBorderRadius: firstRow ? getComputedStyle(firstRow).borderTopLeftRadius : null,
          rowCount: table ? table.querySelectorAll('tbody tr').length : 0,
          lang: html.lang,
          dir: html.dir,
          articles: document.querySelectorAll('article.help-article').length,
          styleRuleCount: (() => { try { return document.styleSheets[0]?.cssRules.length ?? -1; } catch { return -1; } })(),
          viewportMeta: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null,
          cspViolations: Array.isArray(window.__cspViolations) ? window.__cspViolations.map((v) => ({ ...v })) : null,
        };
      });
      evidence.responsive.locales[locale] = mobile;
      check(`mobile-${locale}-390pxNoHorizontalOverflow`, mobile.innerWidth === 390 && mobile.htmlClientWidth === 390
        && mobile.htmlScrollWidth <= mobile.innerWidth && mobile.bodyScrollWidth <= mobile.innerWidth
        && mobile.offenders.length === 0, {
        innerWidth: mobile.innerWidth, htmlClientWidth: mobile.htmlClientWidth,
        htmlScrollWidth: mobile.htmlScrollWidth, bodyScrollWidth: mobile.bodyScrollWidth,
        offenders: mobile.offenders,
      });
      check(`mobile-${locale}-responsiveTableSwitchToCardsApplies`, mobile.mediaNarrowMatches === true
        && mobile.tableDisplay === 'block' && mobile.theadPosition === 'absolute'
        && mobile.rowBorderRadius !== '0px' && mobile.rowCount > 0, {
        mediaNarrowMatches: mobile.mediaNarrowMatches,
        tableDisplay: mobile.tableDisplay,
        theadPosition: mobile.theadPosition,
        rowBorderRadius: mobile.rowBorderRadius,
        rowCount: mobile.rowCount,
      });
      check(`mobile-${locale}-langDirAndArticlesStillRender`, mobile.lang === locale
        // W761-F8: the current merged source has 30 articles (was 29 in v1.2.0).
        && mobile.dir === (locale === 'ar' ? 'rtl' : 'ltr') && mobile.articles === manifest.counts.articlesPerLocale[locale]
        && mobile.styleRuleCount > 50 && mobile.viewportMeta === 'width=device-width, initial-scale=1'
        && mobile.scrollingElementTag === 'HTML', {
        lang: mobile.lang, dir: mobile.dir, articles: mobile.articles,
        styleRuleCount: mobile.styleRuleCount, viewportMeta: mobile.viewportMeta,
      });
      if (mobile.cspViolations) {
        if (mobile.cspViolations.length > 0) normalCspViolations.push({ scope: `mobile-${locale}`, violations: mobile.cspViolations });
        check(`mobile-${locale}-noCspViolations`, mobile.cspViolations.length === 0, { violations: mobile.cspViolations });
      }
      const shot = await captureScreenshot(mobilePage, locale, 'mobile', view);
      check(`screenshot${locale === 'en' ? 'En' : 'Ar'}MobileIsRealViewportPng`, shot.pngSignature === '89504e470d0a1a0a'
        && shot.width === view.width * view.deviceScaleFactor && shot.height === view.height * view.deviceScaleFactor
        && shot.bytes > 1000 && shot.scrollYAtCapture === 0, shot);
      await mobileContext.close();
    }

    // ---------------------------------------------------------------------
    // 7. Offline (`offline: true`) file:// loads of the same temp export
    // ---------------------------------------------------------------------
    const offlineView = { width: 1200, height: 800 };
    const offlineContext = await browser.newContext({
      offline: true,
      viewport: { width: offlineView.width, height: offlineView.height },
      colorScheme: 'light',
    });
    await offlineContext.addInitScript(installCspCollector);
    const offlinePrefix = pathToFileURL(tempDir + path.sep).href;
    const offlineNetwork = { fileRequests: [], externalAttempts: [], disallowedRequests: [] };
    await offlineContext.route('**/*', async (route) => {
      try {
        const request = route.request();
        const rawUrl = request.url();
        if (rawUrl.startsWith(offlinePrefix)) {
          const relative = decodeURIComponent(rawUrl.slice(offlinePrefix.length).split('#')[0]);
          if (allowedFiles.has(relative)) {
            offlineNetwork.fileRequests.push({ path: relative, resourceType: request.resourceType() });
            await route.continue();
            return;
          }
          offlineNetwork.disallowedRequests.push(rawUrl);
          await route.abort('blockedbyclient');
          return;
        }
        offlineNetwork.externalAttempts.push({ url: rawUrl, resourceType: request.resourceType() });
        await route.abort('blockedbyclient');
      } catch (error) {
        network.routeErrors.push(`offline:${String(error?.message ?? error).slice(0, 300)}`);
      }
    });
    const offlinePage = await offlineContext.newPage();
    instrumentPage(offlinePage, 'offline-file');
    const offlineLocaleResults = [];
    for (const [locale, query, expectedSlug] of [
      ['en', 'restore backup', 'backup-restore'],
      ['ar', 'ازاي أوقف الوكيل؟', 'emergency-stop'],
    ]) {
      const fileUrl = pathToFileURL(path.join(tempDir, locale, 'index.html')).href;
      const fileResponse = await offlinePage.goto(fileUrl, { waitUntil: 'load' })
        .then((res) => ({ ok: Boolean(res), status: res?.status() ?? null }))
        .catch((error) => ({ ok: false, status: null, error: String(error.message).slice(0, 300) }));
      must(`offline-${locale}-fileLoadSucceedsWithOfflineTrue`, fileResponse.ok && fileResponse.status === 200
        && new URL(offlinePage.url()).protocol === 'file:', fileResponse);
      const beforeSearch = await offlinePage.evaluate(() => ({
        onLine: navigator.onLine,
        lang: document.documentElement.lang,
        dir: document.documentElement.dir,
        title: document.title,
        articles: document.querySelectorAll('article.help-article').length,
        styleRuleCount: (() => { try { return document.styleSheets[0]?.cssRules.length ?? -1; } catch { return -1; } })(),
        csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
        cspViolations: Array.isArray(window.__cspViolations) ? window.__cspViolations.map((v) => ({ ...v })) : null,
      }));
      check(`offline-${locale}-reportsOfflineAndRendersLocale`, beforeSearch.onLine === false
        && beforeSearch.lang === locale && beforeSearch.dir === (locale === 'ar' ? 'rtl' : 'ltr')
        && beforeSearch.articles === manifest.counts.articlesPerLocale[locale] && beforeSearch.styleRuleCount > 50, beforeSearch);
      if (beforeSearch.cspViolations) {
        if (beforeSearch.cspViolations.length > 0) normalCspViolations.push({ scope: `offline-${locale}`, violations: beforeSearch.cspViolations });
        check(`offline-${locale}-noCspViolations`, beforeSearch.cspViolations.length === 0, { violations: beforeSearch.cspViolations });
      }
      await offlinePage.locator('#help-search').fill(query);
      const offlineResults = await offlinePage.waitForFunction(() => document.querySelectorAll('#help-search-results li').length > 0, null, { timeout: 4000 })
        .then(() => true).catch(() => false);
      const offlineSearch = await offlinePage.evaluate(() => {
        const first = document.querySelector('#help-search-results li a.result-title');
        return {
          resultCount: document.querySelectorAll('#help-search-results li').length,
          firstHref: first?.getAttribute('href') ?? null,
          firstTitle: (first?.textContent || '').trim(),
          status: (document.getElementById('help-search-status')?.textContent || '').trim(),
          scrollX: window.scrollX,
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
        };
      });
      const offlineMatched = offlineResults && offlineSearch.resultCount > 0
        && (offlineSearch.firstHref || '').startsWith(`#${expectedSlug}`);
      check(`offline-${locale}-localSearchWorksWithoutNetwork`, offlineMatched
        && offlineSearch.scrollWidth <= offlineSearch.innerWidth, {
        query, expectedSlug, offlineResults, ...offlineSearch,
      });
      offlineLocaleResults.push({ locale, query, expectedSlug, loaded: fileResponse.ok, onLine: beforeSearch.onLine, ...offlineSearch, matched: offlineMatched });
    }
    const offlineCspFinal = await offlinePage.evaluate(() => (Array.isArray(window.__cspViolations) ? window.__cspViolations.map((v) => ({ ...v })) : []));
    if (offlineCspFinal.length > 0) normalCspViolations.push({ scope: 'offline-file-final', violations: offlineCspFinal });
    check('offlineContextOnlyRequestedExportedFileUrlsAndNoExternal', offlineNetwork.externalAttempts.length === 0
      && offlineNetwork.disallowedRequests.length === 0 && offlineNetwork.fileRequests.length >= 2
      && offlineNetwork.fileRequests.every((request) => allowedFiles.has(request.path)), {
      fileRequests: offlineNetwork.fileRequests,
      externalAttempts: offlineNetwork.externalAttempts,
      disallowedRequests: offlineNetwork.disallowedRequests,
    });
    evidence.offline = {
      contextOffline: true,
      transport: 'file://',
      navigatorOnlineObserved: offlineLocaleResults.every((entry) => entry.onLine === false),
      fileRequests: offlineNetwork.fileRequests,
      externalAttempts: offlineNetwork.externalAttempts,
      disallowedRequests: offlineNetwork.disallowedRequests,
      localeResults: offlineLocaleResults,
    };
    await offlineContext.close();

    // Blocker control in its own context: a deliberate non-local navigation
    // must be aborted and recorded before any network access. This is separate
    // from the page traffic count, which stays at zero external attempts.
    const blockerProbe = {
      attemptedUrl: 'https://example.invalid/shall-v10-nonlocal-blocker-probe',
      recorded: [],
      gotoError: null,
      blocked: false,
    };
    const blockerContext = await browser.newContext({ viewport: { width: 420, height: 300 } });
    await blockerContext.route('**/*', async (route) => {
      blockerProbe.recorded.push(route.request().url());
      await route.abort('blockedbyclient').catch(() => {});
    });
    const blockerPage = await blockerContext.newPage();
    try {
      await blockerPage.goto(blockerProbe.attemptedUrl, { waitUntil: 'commit', timeout: 5000 });
    } catch (error) {
      blockerProbe.gotoError = String(error?.message || error).split('\n')[0].slice(0, 300);
    }
    blockerProbe.blocked = Boolean(blockerProbe.gotoError)
      && blockerProbe.recorded.length === 1
      && blockerProbe.recorded[0] === blockerProbe.attemptedUrl;
    await blockerContext.close();
    check('nonLocalBlockerControlAbortsAndRecordsAnExternalAttempt',
      blockerProbe.blocked === true && blockerProbe.recorded.length === 1, blockerProbe);

    // ---------------------------------------------------------------------
    // 8. Cross-cutting network / console / CSP / screenshot assertions
    // ---------------------------------------------------------------------
    const browserServerRequests = serverRequests.filter((entry) => entry.phase === 'browser');
    const browserServerPaths = Array.from(new Set(browserServerRequests.map((entry) => {
      try { return decodeURIComponent(new URL(entry.url, origin).pathname).replace(/^\/+/, ''); } catch { return ''; }
    })));
    evidence.server = {
      bindHost: '127.0.0.1',
      port,
      origin,
      allowlist: [...allowedFiles.keys()],
      probe: serverProbe,
      browserRequestCount: browserServerRequests.length,
      browserRequestPaths: browserServerPaths,
      browserStatusCounts: browserServerRequests.reduce((counts, entry) => {
        counts[String(entry.status)] = (counts[String(entry.status)] || 0) + 1;
        return counts;
      }, {}),
      allRequests: serverRequests,
    };
    evidence.network = {
      origin,
      localRequests: network.localRequests,
      externalAttempts: network.externalAttempts,
      disallowedLocalRequests: network.disallowedLocalRequests,
      blockedNonLocalCount: network.blockedNonLocalCount,
      routeErrors: network.routeErrors,
      localRequestCount: network.localRequests.length,
      localRequestPaths: Array.from(new Set(network.localRequests.map((entry) => entry.path))),
      onlyAllowedPaths: network.localRequests.every((entry) => allowedFiles.has(entry.path)),
      hasNoSearchQueryStrings: network.localRequests.every((entry) => entry.search === ''),
      blockerControl: blockerProbe,
    };
    check('browserMadeZeroNonLocalRequestsAllBlockedAndRecorded', network.externalAttempts.length === 0
      && network.blockedNonLocalCount === 0 && network.disallowedLocalRequests.length === 0
      && network.routeErrors.length === 0, {
      externalAttempts: network.externalAttempts,
      blockedNonLocalCount: network.blockedNonLocalCount,
      disallowedLocalRequests: network.disallowedLocalRequests,
      routeErrors: network.routeErrors,
    });
    check('browserOnlyRequestedAllowListedExportedFiles', network.localRequests.length > 0
      && network.localRequests.every((entry) => allowedFiles.has(entry.path))
      && network.localRequests.every((entry) => entry.method === 'GET' && entry.search === '')
      && Array.from(new Set(network.localRequests.map((entry) => entry.path)))
        .every((requestPath) => requestPath === 'en/index.html' || requestPath === 'ar/index.html'),
    { localRequestPaths: Array.from(new Set(network.localRequests.map((entry) => entry.path))), count: network.localRequests.length });
    check('loopbackServerServedOnlyBrowserRequestsWith200', browserServerRequests.length === network.localRequests.length
      && browserServerRequests.length > 0 && browserServerRequests.every((entry) => entry.status === 200)
      && browserServerPaths.every((requestPath) => allowedFiles.has(requestPath)), {
      browserServerRequestCount: browserServerRequests.length,
      routeRequestCount: network.localRequests.length,
      browserRequestPaths: browserServerPaths,
      statusCounts: evidence.server.browserStatusCounts,
    });
    check('normalBrowserConsoleHasZeroErrorsAndZeroPageErrors',
      evidence.diagnostics.consoleErrors.length === 0 && evidence.diagnostics.pageErrors.length === 0
        && dialogRecords.length === 0 && evidence.diagnostics.dialogs.length === 0, {
      consoleErrors: evidence.diagnostics.consoleErrors,
      pageErrors: evidence.diagnostics.pageErrors,
      warnings: evidence.diagnostics.consoleWarnings,
      dialogs: dialogRecords,
    });
    check('allNormalPageCspViolationsAreZero', normalCspViolations.length === 0, {
      violations: normalCspViolations,
    });
    evidence.csp.normalViolations = normalCspViolations;
    evidence.csp.normalViolationCount = normalCspViolations.length;

    const screenshotKeys = evidence.screenshots.map((shot) => `${shot.locale}-${shot.formFactor}`).sort();
    check('screenshotsCoverEnglishArabicDesktopMobileAsPng',
      evidence.screenshots.length === 4
        && screenshotKeys.join(',') === ['ar-desktop', 'ar-mobile', 'en-desktop', 'en-mobile'].join(',')
        && evidence.screenshots.every((shot) => shot.pngSignature === '89504e470d0a1a0a'
          && shot.bytes > 1000 && shot.sha256.length === 64), {
        screenshots: evidence.screenshots.map(({ file, locale, formFactor, width, height, bytes, sha256 }) => ({
          file, locale, formFactor, width, height, bytes, sha256,
        })),
      });
    evidence.diagnostics.dialogs = dialogRecords;
    evidence.toolchain.chromiumUserAgent = await browser.version();
  } catch (error) {
    fatalError = error;
    evidence.error = { name: error?.name || 'Error', message: String(error?.message || error).slice(0, 2500) };
  } finally {
    try { if (browser) await browser.close(); } catch { /* best-effort close */ }
    try {
      if (server) {
        await new Promise((resolve) => {
          server.close(() => resolve());
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        });
      }
    } catch { /* best-effort close */ }
    try { if (tempDir) rmSync(tempDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }

    evidence.finishedAt = new Date().toISOString();
    evidence.checks = checks;
    evidence.checksTotal = Object.keys(checks).length;
    evidence.checksPassed = Object.values(checks).filter(Boolean).length;
    evidence.failedCheckNames = Object.keys(checks).filter((name) => !checks[name]);
    evidence.ok = !fatalError && evidence.failedCheckNames.length === 0;
    evidence.result = evidence.ok ? 'pass' : 'fail';
    evidence.summary = {
      result: evidence.result,
      checksTotal: evidence.checksTotal,
      checksPassed: evidence.checksPassed,
      checksFailed: evidence.failedCheckNames.length,
      failedCheckNames: evidence.failedCheckNames,
      sourceVersion: evidence.source?.version ?? null,
      browserVersion: evidence.toolchain?.chromium ?? null,
      locales: evidence.export?.locales ?? null,
      exportedFiles: evidence.export?.files?.length ?? null,
      namedQueryCases: evidence.namedQueryResults.length,
      namedQueryMatches: evidence.namedQueryResults.filter((entry) => entry.matchedFirstResult).length,
      nonLocalRequestAttempts: evidence.network?.externalAttempts?.length ?? null,
      blockerControlBlocked: evidence.network?.blockerControl?.blocked ?? null,
      normalConsoleErrors: evidence.diagnostics.consoleErrors.length,
      normalCspViolations: evidence.csp.normalViolations.length,
      screenshots: evidence.screenshots.length,
    };
    try {
      mkdirSync(path.dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    } catch (writeError) {
      fatalError = fatalError || writeError;
    }
    if (fatalError) throw fatalError;
    assert.deepEqual(evidence.failedCheckNames, [], `V10 static-help browser checks failed: ${evidence.failedCheckNames.join(', ')}`);
  }
});
