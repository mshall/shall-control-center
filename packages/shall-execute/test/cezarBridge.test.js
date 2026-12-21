import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CEZAR_PIN,
  CEZAR_SOURCE_SIGNALS,
  CEZAR_UPSTREAM_ROUTES,
  probeCezar,
} from '../src/cezarBridge.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const REAL_VENDOR = fileURLToPath(new URL('../../../vendor/cezar/', import.meta.url));

/** Build a tiny synthetic Cezar source tree under `<temp>/vendor/cezar`. */
function makeVendorTree({ version = CEZAR_PIN.version, commit = CEZAR_PIN.commit, omit = [] } = {}) {
  const repoRoot = mkdtempSync(join(tmpdir(), 'shall-cezar-probe-'));
  const vendorDir = join(repoRoot, 'vendor', 'cezar');
  mkdirSync(join(vendorDir, 'packages', 'cezar'), { recursive: true });
  writeFileSync(
    join(vendorDir, 'packages', 'cezar', 'package.json'),
    JSON.stringify({ name: CEZAR_PIN.packageName, version }),
  );
  // Several signals can live in one file (server.ts); write all markers per file.
  const markersByFile = new Map();
  for (const signal of CEZAR_SOURCE_SIGNALS) {
    if (omit.includes(signal.key)) continue;
    const markers = markersByFile.get(signal.file) ?? [];
    markers.push(signal.marker);
    markersByFile.set(signal.file, markers);
  }
  for (const [file, markers] of markersByFile) {
    const target = join(vendorDir, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${markers.join('\n')}\n`);
  }
  if (commit) {
    mkdirSync(join(vendorDir, '.git'), { recursive: true });
    writeFileSync(join(vendorDir, '.git', 'HEAD'), `${commit}\n`);
  }
  return { repoRoot, vendorDir };
}

function removeAfter(t, dir) {
  t.after(() => rmSync(dir, { recursive: true, force: true }));
}

test('absent vendor: unavailable with vendor-missing, ordered steps, and no side effects', (t) => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'shall-cezar-absent-'));
  removeAfter(t, repoRoot);

  const probe = probeCezar({ repoRoot });

  assert.equal(probe.available, false);
  assert.equal(probe.integration, 'probe-only');
  assert.equal(probe.reasonCode, 'vendor-missing');
  assert.match(probe.reason, /read-only and offline/);
  assert.equal(probe.vendor.present, false);
  assert.equal(probe.vendor.path, join(repoRoot, 'vendor', 'cezar'));
  assert.equal(Object.values(probe.vendor.signals).every((value) => value === false), true);
  assert.deepEqual(probe.vendor.missingSignals, CEZAR_SOURCE_SIGNALS.map((signal) => signal.key));
  assert.equal(probe.delegation.implemented, false);
  assert.equal(probe.delegation.liveProbePerformed, false);
  assert.equal(probe.delegation.transport, null);
  assert.equal(probe.delegation.upstreamRoutes, CEZAR_UPSTREAM_ROUTES);

  assert.ok(probe.requiredSteps.length > 0);
  assert.match(probe.requiredSteps[0], /git submodule update --init --depth 1 vendor\/cezar/);
  assert.ok(probe.requiredSteps.some((step) => step.includes('single claim owner')));
  assert.equal(existsSync(join(repoRoot, 'vendor')), false, 'the probe must not create the vendor directory');
});

test('present pinned fixture: every source signal is found, but handoff is still unavailable', (t) => {
  const { repoRoot, vendorDir } = makeVendorTree();
  removeAfter(t, repoRoot);

  const probe = probeCezar({ repoRoot });

  assert.equal(probe.available, false);
  assert.equal(probe.reasonCode, 'handoff-not-implemented');
  assert.equal(probe.vendor.present, true);
  assert.equal(probe.vendor.path, vendorDir);
  assert.equal(probe.vendor.name, CEZAR_PIN.packageName);
  assert.equal(probe.vendor.version, CEZAR_PIN.version);
  assert.equal(probe.vendor.versionMatchesPin, true);
  assert.equal(probe.vendor.commit, CEZAR_PIN.commit);
  assert.equal(probe.vendor.commitMatchesPin, true);
  assert.equal(probe.vendor.nodeModulesPresent, false);
  assert.equal(probe.vendor.serverDistPresent, false);
  assert.deepEqual(probe.vendor.missingSignals, []);
  assert.ok(Object.values(probe.vendor.signals).every(Boolean));
  assert.match(probe.reason, /DurablePromptScheduler still claims and executes prompt runs locally/);
  assert.ok(!probe.requiredSteps[0].startsWith('Initialize'), 'init step is not required when source is present');
  assert.ok(probe.requiredSteps.some((step) => step.includes('POST /api/v1/p/:projectId/runs')));
});

test('version drift: reports vendor-version-mismatch and stays unavailable', (t) => {
  const { repoRoot } = makeVendorTree({ version: '0.22.0' });
  removeAfter(t, repoRoot);

  const probe = probeCezar({ repoRoot });

  assert.equal(probe.available, false);
  assert.equal(probe.reasonCode, 'vendor-version-mismatch');
  assert.equal(probe.vendor.version, '0.22.0');
  assert.equal(probe.vendor.versionMatchesPin, false);
  assert.match(probe.reason, /0\.22\.0/);
  assert.ok(probe.requiredSteps[0].includes('Re-check out vendor/cezar at the pin'));
});

test('commit drift: the pinned package version at another commit is flagged', (t) => {
  const { repoRoot } = makeVendorTree({ commit: 'a'.repeat(40) });
  removeAfter(t, repoRoot);

  const probe = probeCezar({ repoRoot });

  assert.equal(probe.available, false);
  assert.equal(probe.reasonCode, 'vendor-commit-mismatch');
  assert.equal(probe.vendor.commit, 'a'.repeat(40));
  assert.equal(probe.vendor.commitMatchesPin, false);
});

test('missing .git metadata leaves the commit unknown without claiming a mismatch', (t) => {
  const { repoRoot } = makeVendorTree({ commit: null });
  removeAfter(t, repoRoot);

  const probe = probeCezar({ repoRoot });

  assert.equal(probe.available, false);
  assert.equal(probe.reasonCode, 'handoff-not-implemented');
  assert.equal(probe.vendor.commit, null);
  assert.equal(probe.vendor.commitMatchesPin, null);
  assert.equal(probe.vendor.versionMatchesPin, true);
});

test('missing source signal: source-incomplete names the absent marker', (t) => {
  const { repoRoot } = makeVendorTree({ omit: ['createRunRoute'] });
  removeAfter(t, repoRoot);

  const probe = probeCezar({ repoRoot });

  assert.equal(probe.available, false);
  assert.equal(probe.reasonCode, 'source-incomplete');
  assert.deepEqual(probe.vendor.missingSignals, ['createRunRoute']);
  assert.equal(probe.vendor.signals.createRunRoute, false);
  assert.equal(probe.vendor.signals.healthRoute, true);
});

test('vendorDir overrides repoRoot/vendor/cezar', (t) => {
  const { vendorDir } = makeVendorTree();
  removeAfter(t, dirname(dirname(vendorDir))); // <temp> root = parent of <temp>/vendor
  const otherRepoRoot = mkdtempSync(join(tmpdir(), 'shall-cezar-other-'));
  removeAfter(t, otherRepoRoot);

  const probe = probeCezar({ repoRoot: otherRepoRoot, vendorDir });

  assert.equal(probe.vendor.path, vendorDir);
  assert.equal(probe.vendor.present, true);
  assert.equal(probe.reasonCode, 'handoff-not-implemented');
  assert.equal(probe.available, false);
});

test('real pinned vendor/cezar (read-only): present, pinned, and still unavailable', (t) => {
  if (!existsSync(join(REAL_VENDOR, 'packages', 'cezar', 'package.json'))) {
    t.skip('vendor/cezar submodule is not initialized in this checkout');
    return;
  }

  const probe = probeCezar({ repoRoot: REPO_ROOT });

  assert.equal(probe.available, false);
  assert.equal(probe.vendor.present, true);
  assert.equal(probe.vendor.name, CEZAR_PIN.packageName);
  assert.equal(probe.vendor.version, CEZAR_PIN.version);
  assert.equal(probe.vendor.versionMatchesPin, true);
  assert.notEqual(probe.vendor.commitMatchesPin, false);
  assert.deepEqual(probe.vendor.missingSignals, []);
  assert.ok(Object.values(probe.vendor.signals).every(Boolean));
  assert.equal(probe.reasonCode, 'handoff-not-implemented');
  assert.equal(probe.delegation.implemented, false);
});
