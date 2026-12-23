import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ONBOARDING_DISCOVERY_SCHEMA,
  ONBOARDING_DISCOVERY_VERSION,
  ONBOARDING_CONFIDENCE_LEVELS,
  ONBOARDING_CONFIDENCE_RANK,
  ONBOARDING_DISCOVERY_EFFECTS,
  ONBOARDING_OWNER_REVIEW,
  ONBOARDING_CONFIRMATION_STEP_IDS,
  ONBOARDING_TEAM_ROLE_IDS,
  OnboardingDiscoveryError,
  buildOnboardingDiscovery,
  digestOnboardingDiscovery,
} from '../src/onboardingDiscovery.js';
import * as onboardingDiscoveryModule from '../src/onboardingDiscovery.js';

const ECHO = 'DO_NOT_ECHO';

function file(path, content) {
  return { path, content };
}

function jsonFile(path, value) {
  return { path, content: JSON.stringify(value) };
}

function assertErrorCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof OnboardingDiscoveryError, `expected OnboardingDiscoveryError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    return true;
  });
}

function assertDeepFrozen(value) {
  if (value === null || typeof value !== 'object') return;
  assert.ok(Object.isFrozen(value), 'expected every object and array in the result to be frozen');
  for (const child of Object.values(value)) assertDeepFrozen(child);
}

function reorderInput(input) {
  const copy = JSON.parse(JSON.stringify(input));
  copy.folders.reverse();
  for (const folder of copy.folders) {
    if (Array.isArray(folder.files)) folder.files.reverse();
  }
  return copy;
}

function reactInput() {
  return {
    scope: { authorizedFolderIds: ['folder-web'] },
    folders: [{
      id: 'folder-web',
      path: 'apps/web',
      projectId: 'project-web',
      repositoryRoot: true,
      files: [
        jsonFile('package.json', {
          name: 'acme-web',
          version: '1.0.0',
          description: `${ECHO}_DESCRIPTION`,
          author: `${ECHO}_AUTHOR`,
          repository: { type: 'git', url: `https://${ECHO}_HOST.example/repo.git` },
          scripts: {
            dev: `vite --host ${ECHO}_DEV_BODY`,
            test: `vitest run ${ECHO}_TEST_BODY`,
            'test:watch': `vitest watch ${ECHO}_WATCH_BODY`,
            build: `tsc -b && vite build ${ECHO}_BUILD_BODY`,
          },
          dependencies: { react: '^18.2.0', 'react-dom': '^18.2.0', 'left-pad': 'file:/Users/DO_NOT_ECHO_VERSION_PATH' },
          devDependencies: { typescript: '^5.4.0', vite: '^5.2.0', vitest: '^1.5.0' },
        }),
        file('package-lock.json', `{"lockfileVersion":3,"name":"${ECHO}_LOCK_BODY"}`),
        file('tsconfig.json', '{"compilerOptions":{"noEmit":true}}'),
        file('vitest.config.ts', `export default {} // ${ECHO}_CONFIG_BODY`),
        file('src/main.tsx', `export const main = 1; // ${ECHO}_SOURCE`),
        file('src/App.tsx', `export function App() { return null; } // ${ECHO}_SOURCE`),
        file('src/App.test.tsx', `test('ok', () => {}); // ${ECHO}_SOURCE`),
      ],
    }],
  };
}

function pythonInput() {
  const pyproject = [
    '[build-system]',
    'requires = ["setuptools>=68", "wheel"]',
    'build-backend = "setuptools.build_meta"',
    '',
    '[project]',
    'name = "acme-api"',
    'description = "DO_NOT_ECHO_PY_DESCRIPTION"',
    'dependencies = [',
    '  "fastapi>=0.110",',
    '  "pydantic>=2.6",',
    ']',
    '',
    '[project.optional-dependencies]',
    'dev = ["pytest>=8.0"]',
    '',
    '[tool.pytest.ini_options]',
    'testpaths = ["tests"]',
  ].join('\n');
  return {
    scope: { authorizedFolderIds: ['folder-api'] },
    folders: [{
      id: 'folder-api',
      path: 'services/api',
      repositoryRoot: true,
      files: [
        file('pyproject.toml', pyproject),
        file('requirements.txt', [
          '# DO_NOT_ECHO_REQUIREMENT_COMMENT',
          '--extra-index-url https://DO_NOT_ECHO_INDEX.example/simple',
          'httpx==0.27.0',
          'uvicorn[standard]>=0.29.0',
        ].join('\n')),
        file('pytest.ini', `[pytest]\naddopts = -q ${ECHO}_PYTEST_INI\n`),
        file('app/main.py', `from fastapi import FastAPI\n# ${ECHO}_PY_SOURCE`),
        file('tests/test_app.py', 'def test_ok():\n    assert True\n'),
      ],
    }],
  };
}

function monorepoInput() {
  return {
    scope: { authorizedFolderIds: ['folder-root', 'folder-ui', 'folder-api'] },
    folders: [
      {
        id: 'folder-root',
        path: '.',
        boundary: 'repository',
        files: [
          jsonFile('package.json', {
            name: 'acme-monorepo',
            private: true,
            workspaces: ['packages/*'],
            scripts: {
              test: `turbo test ${ECHO}_ROOT_TEST_BODY`,
              build: `turbo build ${ECHO}_ROOT_BUILD_BODY`,
            },
            devDependencies: { turbo: '^2.0.0', typescript: '^5.4.0' },
          }),
          file('pnpm-workspace.yaml', "packages:\n  - 'packages/*'\n"),
          file('pnpm-lock.yaml', "lockfileVersion: '9.0'\n"),
          file('README.md', `# ${ECHO}_README\n`),
        ],
      },
      {
        id: 'folder-ui',
        path: 'packages/ui',
        files: [
          jsonFile('package.json', {
            name: '@acme/ui',
            scripts: { test: 'vitest run', build: 'vite build' },
            dependencies: { react: '^18.2.0' },
            devDependencies: { vitest: '^1.5.0' },
          }),
          file('src/Button.tsx', 'export const Button = () => null;'),
          file('vitest.config.ts', 'export default {};'),
        ],
      },
      {
        id: 'folder-api',
        path: 'packages/api',
        files: [
          jsonFile('package.json', {
            name: '@acme/api',
            scripts: { test: 'node --test', build: 'tsc -p tsconfig.json' },
            dependencies: { '@acme/ui': 'workspace:*', lodash: '^4.17.21' },
            devDependencies: { typescript: '^5.4.0' },
          }),
          file('tsconfig.json', '{}'),
          file('src/index.ts', 'export const api = 1;'),
        ],
      },
    ],
  };
}

function nestedRepositoryInput() {
  return {
    scope: { authorizedFolderIds: ['workspaceRoot', 'serviceApi', 'nestedRepo', 'demoFolder'] },
    folders: [
      {
        id: 'workspaceRoot',
        path: '.',
        repositoryRoot: true,
        files: [
          jsonFile('package.json', { name: 'root-workspace', scripts: { test: 'node --test' } }),
          file('README.md', `# ${ECHO}_ROOT_README`),
        ],
      },
      {
        id: 'serviceApi',
        path: 'services/api',
        files: [
          jsonFile('package.json', {
            name: '@acme/api',
            scripts: { test: 'node --test' },
            dependencies: { express: '^4.19.0' },
          }),
          file('server.js', `// ${ECHO}_API_SOURCE`),
          file('server.test.js', 'test("ok", () => {});'),
        ],
      },
      {
        id: 'nestedRepo',
        path: 'vendor/widget',
        boundary: 'repository',
        files: [
          file('.git/HEAD', `ref: refs/heads/${ECHO}_BRANCH\n`),
          jsonFile('package.json', {
            name: 'widget',
            scripts: { build: `node build.js ${ECHO}_WIDGET_BUILD` },
            dependencies: { react: '^18.0.0' },
          }),
          file('src/widget.tsx', 'export const Widget = () => null;'),
        ],
      },
      {
        id: 'demoFolder',
        path: 'vendor/widget/examples/demo',
        files: [
          jsonFile('package.json', {
            name: 'demo',
            scripts: { test: 'node --test' },
            dependencies: { widget: '^1.0.0' },
          }),
          file('index.js', 'export const demo = 1;'),
          file('index.test.js', 'test("ok", () => {});'),
        ],
      },
    ],
  };
}

test('discovers a synthetic React + TypeScript app from manifests without executing scripts', () => {
  const input = reactInput();
  const result = buildOnboardingDiscovery(input);

  assert.equal(result.schema, ONBOARDING_DISCOVERY_SCHEMA);
  assert.equal(result.version, ONBOARDING_DISCOVERY_VERSION);
  assert.equal(result.mode, 'guided_workspace_discovery');
  assert.equal(result.readOnly, true);
  assert.equal(result.automatic, false);
  assert.equal(result.executesScripts, false);
  assert.deepEqual(result.effects, ONBOARDING_DISCOVERY_EFFECTS);
  assert.equal(result.ownerReview.required, true);
  assert.equal(result.ownerReview.requiredBefore, 'running_any_discovered_script_or_command');
  assert.equal(result.ownerReview.confirmationStepId, 'approve_discovered_script_execution');
  assert.deepEqual(result.ownerReview, ONBOARDING_OWNER_REVIEW);

  assert.equal(result.scope.policy, 'authorized_folder_descriptors_only');
  assert.equal(result.scope.visibleFolderCount, 1);
  assert.equal(result.scope.opaqueExcludedFolderCount, 0);
  assert.equal(result.scope.restrictedScopePrecedence, true);
  assert.equal(result.scope.restrictedScopeIdsExposed, false);
  assert.equal(result.scope.ownershipGrantsVisibility, false);
  assert.deepEqual(result.scope.authorizedFolderIds, ['folder-web']);

  assert.equal(result.summary.folderCount, 1);
  assert.equal(result.summary.repositoryCount, 1);
  assert.equal(result.summary.nestedRepositoryCount, 0);
  assert.equal(result.summary.packageCount, 1);
  assert.equal(result.summary.isMonorepo, false);
  assert.equal(result.repositoryBoundaries.length, 1);
  assert.equal(result.repositoryBoundaries[0].path, 'apps/web');
  assert.deepEqual(result.repositoryBoundaries[0].evidence, ['apps/web#repository_boundary_descriptor']);
  assert.equal(result.repositoryBoundaries[0].confidence, 'high');
  assert.deepEqual(result.nestedRepositories, []);

  assert.equal(result.stack.primary, 'typescript');
  const languages = Object.fromEntries(result.stack.languages.map((entry) => [entry.id, entry.confidence]));
  assert.equal(languages.typescript, 'high');
  assert.equal(languages.javascript, 'medium');
  const react = result.stack.frameworks.find((entry) => entry.id === 'react');
  assert.ok(react);
  assert.equal(react.confidence, 'high');
  assert.ok(react.evidence.some((entry) => entry.endsWith('package.json#dependency:react')));
  assert.ok(react.evidence.includes('apps/web/src/App.tsx#source'));
  assert.deepEqual(result.stack.packageManagers.detected.map((entry) => entry.id), ['npm']);
  assert.equal(result.stack.packageManagers.selected, 'npm');
  assert.equal(result.stack.packageManagers.conflict, false);
  const vitest = result.stack.testRunners.find((entry) => entry.id === 'vitest');
  assert.equal(vitest.confidence, 'high');
  assert.ok(vitest.evidence.includes('apps/web/vitest.config.ts#config'));

  const pkg = result.packages[0];
  assert.equal(pkg.id, 'package:folder-web:npm');
  assert.equal(pkg.name, 'acme-web');
  assert.equal(pkg.ecosystem, 'npm');
  assert.equal(pkg.manager.id, 'npm');
  assert.equal(pkg.manager.source, 'lockfile');
  assert.ok(pkg.dependencies.some((dep) => dep.name === 'react' && dep.scope === 'runtime' && dep.version === '^18.2.0'));
  const leftPad = pkg.dependencies.find((dep) => dep.name === 'left-pad');
  assert.ok(leftPad);
  assert.equal(leftPad.version, null);
  assert.equal(leftPad.scope, 'runtime');
  assert.equal(leftPad.internal, false);
  assert.equal(leftPad.targetPackageId, null);
  assert.deepEqual(pkg.scripts.test, ['test', 'test:watch']);
  assert.deepEqual(pkg.scripts.build, ['build']);
  assert.equal(pkg.scripts.dev, undefined);

  assert.deepEqual(result.commands.test.map((command) => command.command), ['npm run test', 'npm run test:watch']);
  assert.deepEqual(result.commands.build.map((command) => command.command), ['npm run build']);
  for (const command of [...result.commands.test, ...result.commands.build]) {
    assert.equal(command.executed, false);
    assert.equal(command.approved, false);
    assert.equal(command.requiresOwnerReview, true);
    assert.equal(command.confirmationStepId, 'approve_discovered_script_execution');
    assert.equal(typeof command.confidence, 'string');
    assert.ok(ONBOARDING_CONFIDENCE_LEVELS.includes(command.confidence));
  }
  assert.equal(result.commands.test[0].cwd, 'apps/web');
  assert.equal(result.commands.test[0].confidence, 'high');
  assert.equal(result.commands.test[0].runner, 'npm_script');
  assert.equal(result.commands.test[0].discoveredFrom, 'apps/web/package.json#scripts.test');

  assert.equal(result.summary.testCommandCount, 2);
  assert.equal(result.summary.buildCommandCount, 1);
  assert.equal(result.summary.dependencyCount, 6);
  assert.equal(result.capabilities.tests.commandDetected, true);
  assert.equal(result.capabilities.tests.testFilesDetected, true);
  assert.equal(result.capabilities.tests.testFilesCount, 1);
  assert.equal(result.capabilities.build.commandDetected, true);
  assert.equal(result.capabilities.dependencyManifest.detected, true);
  assert.equal(result.capabilities.dependencyManifest.parsedManifestCount, 1);
  assert.equal(result.capabilities.dependencyManifest.malformedManifestCount, 0);
  assert.equal(result.missingCapabilities.length, 0);

  const approvalStep = result.confirmation.steps.find((step) => step.id === 'approve_discovered_script_execution');
  assert.equal(approvalStep.required, true);
  assert.equal(approvalStep.ownerConfirmationRequired, true);
  assert.equal(approvalStep.status, 'pending');
  assert.deepEqual(result.confirmation.steps.map((step) => step.id), ONBOARDING_CONFIRMATION_STEP_IDS);
  assert.ok(result.confirmation.steps.every((step) => step.status === 'pending'));
  assert.equal(result.confirmation.required, true);
  assert.equal(result.confirmation.currentStepId, 'confirm_authorized_scope');
  assert.ok(result.risks.some((risk) => risk.id === 'script_execution_requires_owner_review'));
  const scriptRisk = result.risks.find((risk) => risk.id === 'script_execution_requires_owner_review');
  assert.equal(scriptRisk.confirmationStepId, 'approve_discovered_script_execution');
  assert.equal(scriptRisk.evidence.includes('command:test:npm:folder-web:test'), true);

  assert.equal(JSON.stringify(result).includes(ECHO), false);
  assert.ok(result.safety.omittedUnsafeFieldsCount >= 1);
  assert.equal(result.safety.rawFileContentIncluded, false);
  assert.equal(result.safety.absolutePathsAccepted, false);
  assert.equal(result.safety.discoveredScriptBodiesIncluded, false);
  assert.equal(result.safety.secretValuesIncluded, false);
  assert.equal(result.safety.commandsSynthesizedNotCopied, true);
  assertDeepFrozen(result);
});

test('discovers a synthetic Python FastAPI app, pytest configuration and PEP 517 build configuration', () => {
  const result = buildOnboardingDiscovery(pythonInput());

  assert.equal(result.stack.primary, 'python');
  assert.equal(result.stack.languages.find((entry) => entry.id === 'python').confidence, 'high');
  const fastapi = result.stack.frameworks.find((entry) => entry.id === 'fastapi');
  assert.ok(fastapi);
  assert.equal(fastapi.confidence, 'high');
  const pytest = result.stack.testRunners.find((entry) => entry.id === 'pytest');
  assert.ok(pytest);
  assert.equal(pytest.confidence, 'high');
  assert.ok(pytest.evidence.some((entry) => entry.includes('tool.pytest.ini_options')));
  assert.ok(pytest.evidence.some((entry) => entry.endsWith('pytest.ini#config')));

  assert.equal(result.packages.length, 1);
  const pkg = result.packages[0];
  assert.equal(pkg.id, 'package:folder-api:python');
  assert.equal(pkg.ecosystem, 'python');
  assert.equal(pkg.name, 'acme-api');
  assert.equal(pkg.repositoryId, 'repository:folder-api');
  assert.equal(pkg.manifestPath, 'services/api/pyproject.toml');
  assert.deepEqual(pkg.manifestPaths, ['services/api/pyproject.toml', 'services/api/requirements.txt']);
  assert.deepEqual(pkg.dependencies.map((dep) => dep.name), ['fastapi', 'httpx', 'pydantic', 'uvicorn', 'pytest']);
  assert.equal(pkg.dependencies.find((dep) => dep.name === 'pytest').scope, 'optional');
  assert.equal(pkg.pytestConfigured, true);
  assert.equal(pkg.buildSystem, true);
  assert.ok(pkg.pytestEvidence.includes('services/api/pyproject.toml#tool.pytest.ini_options'));
  assert.ok(pkg.buildSystemEvidence === 'services/api/pyproject.toml#build-system');

  assert.equal(result.commands.test.length, 1);
  assert.equal(result.commands.test[0].command, 'python -m pytest');
  assert.equal(result.commands.test[0].confidence, 'high');
  assert.equal(result.commands.test[0].runner, 'pytest');
  assert.equal(result.commands.test[0].cwd, 'services/api');
  assert.equal(result.commands.test[0].executed, false);
  assert.equal(result.commands.test[0].requiresOwnerReview, true);
  assert.equal(result.commands.build.length, 1);
  assert.equal(result.commands.build[0].command, 'python -m build');
  assert.equal(result.commands.build[0].confidence, 'medium');
  assert.equal(result.commands.build[0].runner, 'python_build');
  assert.equal(result.commands.build[0].executed, false);

  assert.equal(result.capabilities.tests.testFilesCount, 1);
  assert.equal(result.capabilities.build.commandDetected, true);
  assert.equal(result.missingCapabilities.length, 0);
  assert.equal(result.risks.some((risk) => risk.id === 'script_execution_requires_owner_review'), true);
  assert.equal(result.summary.dependencyCount, 5);
  assert.equal(result.summary.internalDependencyCount, 0);
  assert.equal(result.summary.testCommandCount, 1);
  assert.equal(result.summary.buildCommandCount, 1);
  assert.equal(JSON.stringify(result).includes(ECHO), false);

  // A pytest.ini alone is enough to propose pytest at medium confidence, but
  // no build command is invented when no build configuration exists.
  const pytestIniOnly = buildOnboardingDiscovery({
    scope: { authorizedFolderIds: ['folder-ini'] },
    folders: [{
      id: 'folder-ini',
      path: 'services/ini',
      repositoryRoot: true,
      files: [
        file('requirements.txt', 'fastapi==0.110.0\n'),
        file('pytest.ini', '[pytest]\n'),
        file('tests/test_ini.py', 'def test_ok():\n    assert True\n'),
      ],
    }],
  });
  assert.equal(pytestIniOnly.commands.test.length, 1);
  assert.equal(pytestIniOnly.commands.test[0].command, 'python -m pytest');
  assert.equal(pytestIniOnly.commands.test[0].confidence, 'medium');
  assert.equal(pytestIniOnly.commands.test[0].discoveredFrom, 'services/ini/pytest.ini#config');
  assert.equal(pytestIniOnly.commands.build.length, 0);
  assert.ok(pytestIniOnly.missingCapabilities.some((item) => item.id === 'build_command'));
  assert.equal(pytestIniOnly.stack.frameworks.find((entry) => entry.id === 'fastapi').confidence, 'high');
});

test('discovers a pnpm monorepo and resolves a basic internal dependency graph', () => {
  const result = buildOnboardingDiscovery(monorepoInput());

  assert.equal(result.summary.isMonorepo, true);
  assert.equal(result.workspaces.declared, true);
  assert.equal(result.workspaces.isMonorepo, true);
  assert.equal(result.workspaces.roots.length, 2);
  assert.ok(result.workspaces.roots.every((root) => root.path === '.'));
  assert.deepEqual(
    result.workspaces.roots.map((root) => root.source).sort(),
    ['package.json:workspaces', 'pnpm-workspace.yaml:packages'],
  );
  for (const root of result.workspaces.roots) assert.deepEqual(root.globs, ['packages/*']);

  assert.equal(result.summary.packageCount, 3);
  assert.deepEqual(result.packages.map((pkg) => pkg.id), [
    'package:folder-api:npm',
    'package:folder-root:npm',
    'package:folder-ui:npm',
  ]);
  const rootPkg = result.packages.find((pkg) => pkg.folderId === 'folder-root');
  const uiPkg = result.packages.find((pkg) => pkg.folderId === 'folder-ui');
  const apiPkg = result.packages.find((pkg) => pkg.folderId === 'folder-api');
  for (const pkg of [rootPkg, uiPkg, apiPkg]) {
    assert.equal(pkg.manager.id, 'pnpm');
    assert.equal(pkg.manager.source, 'lockfile');
    assert.equal(pkg.manager.confidence, 'high');
    assert.equal(pkg.manager.conflict, false);
    assert.equal(pkg.repositoryId, 'repository:folder-root');
  }
  assert.deepEqual(result.stack.packageManagers.detected.map((entry) => entry.id), ['pnpm']);
  assert.equal(result.stack.packageManagers.selected, 'pnpm');
  assert.equal(result.stack.packageManagers.conflict, false);

  const apiUiDependency = apiPkg.dependencies.find((dep) => dep.name === '@acme/ui');
  assert.equal(apiUiDependency.internal, true);
  assert.equal(apiUiDependency.targetPackageId, 'package:folder-ui:npm');
  assert.equal(apiUiDependency.version, 'workspace:*');
  const lodashDependency = apiPkg.dependencies.find((dep) => dep.name === 'lodash');
  assert.equal(lodashDependency.internal, false);
  assert.equal(lodashDependency.targetPackageId, null);

  assert.equal(result.dependencyGraph.summary.nodeCount, 4);
  assert.equal(result.dependencyGraph.summary.edgeCount, 4);
  assert.equal(result.dependencyGraph.summary.dependsOnEdgeCount, 1);
  assert.equal(result.dependencyGraph.summary.containsEdgeCount, 3);
  const dependencyEdge = result.dependencyGraph.edges.find((edge) => edge.kind === 'depends_on');
  assert.equal(dependencyEdge.from, 'package:folder-api:npm');
  assert.equal(dependencyEdge.to, 'package:folder-ui:npm');
  assert.equal(dependencyEdge.confidence, 'high');
  assert.equal(dependencyEdge.resolution, 'workspace_protocol');
  assert.deepEqual(dependencyEdge.scopes, ['runtime']);
  assert.equal(dependencyEdge.source.path, 'packages/api/package.json');
  assert.equal(result.dependencyGraph.edges.filter((edge) => edge.kind === 'contains').length, 3);
  assert.equal(result.dependencyGraph.nodes.filter((node) => node.kind === 'repository').length, 1);
  assert.equal(result.summary.internalDependencyCount, 1);
  assert.equal(result.summary.dependencyCount, 7);
  assert.deepEqual(result.unknowns, []);
  assert.equal(result.missingCapabilities.length, 0);

  assert.equal(result.commands.test.length, 3);
  assert.equal(result.commands.build.length, 3);
  for (const command of [...result.commands.test, ...result.commands.build]) {
    assert.equal(command.command.startsWith('pnpm run '), true);
    assert.equal(command.confidence, 'high');
    assert.equal(command.executed, false);
    assert.equal(command.requiresOwnerReview, true);
  }
  assert.ok(result.commands.test.some((command) => command.command === 'pnpm run test' && command.packageId === 'package:folder-api:npm'));
  const uiFramework = result.stack.frameworks.find((entry) => entry.id === 'react');
  assert.equal(uiFramework.confidence, 'high');
  assert.equal(result.stack.languages.find((entry) => entry.id === 'typescript').confidence, 'high');
  assert.equal(JSON.stringify(result).includes(ECHO), false);
});

test('detects nested repository boundaries and keeps containment inside the nearest repository', () => {
  const result = buildOnboardingDiscovery(nestedRepositoryInput());

  assert.equal(result.summary.repositoryCount, 2);
  assert.equal(result.summary.nestedRepositoryCount, 1);
  assert.deepEqual(result.repositoryBoundaries.map((boundary) => boundary.id), [
    'repository:workspaceRoot',
    'repository:nestedRepo',
  ]);
  const root = result.repositoryBoundaries.find((boundary) => boundary.folderId === 'workspaceRoot');
  const nested = result.repositoryBoundaries.find((boundary) => boundary.folderId === 'nestedRepo');
  assert.equal(root.nested, false);
  assert.equal(root.parentRepositoryId, null);
  assert.equal(nested.nested, true);
  assert.equal(nested.parentRepositoryId, 'repository:workspaceRoot');
  assert.equal(nested.confidence, 'high');
  assert.ok(nested.evidence.includes('vendor/widget#repository_boundary_descriptor'));
  assert.ok(nested.evidence.includes('vendor/widget/.git/HEAD#git_marker'));
  assert.equal(result.nestedRepositories.length, 1);
  const nestedOnly = result.nestedRepositories[0];
  assert.equal(nestedOnly.id, 'repository:nestedRepo');
  assert.equal(nestedOnly.parentRepositoryId, 'repository:workspaceRoot');
  assert.equal(nestedOnly.parentPath, '.');
  assert.equal(nestedOnly.relativePath, 'vendor/widget');
  assert.equal(nestedOnly.evidence.includes('vendor/widget/.git/HEAD#git_marker'), true);

  const byFolder = Object.fromEntries(result.packages.map((pkg) => [pkg.folderId, pkg]));
  assert.equal(byFolder.serviceApi.repositoryId, 'repository:workspaceRoot');
  assert.equal(byFolder.nestedRepo.repositoryId, 'repository:nestedRepo');
  assert.equal(byFolder.demoFolder.repositoryId, 'repository:nestedRepo');
  assert.equal(byFolder.workspaceRoot.repositoryId, 'repository:workspaceRoot');

  const contains = result.dependencyGraph.edges.filter((edge) => edge.kind === 'contains');
  assert.ok(contains.some((edge) => edge.from === 'repository:workspaceRoot' && edge.to === 'repository:nestedRepo'));
  assert.ok(contains.some((edge) => edge.from === 'repository:workspaceRoot' && edge.to === 'package:serviceApi:npm'));
  assert.ok(contains.some((edge) => edge.from === 'repository:nestedRepo' && edge.to === 'package:nestedRepo:npm'));
  assert.ok(contains.some((edge) => edge.from === 'repository:nestedRepo' && edge.to === 'package:demoFolder:npm'));
  assert.equal(
    contains.some((edge) => edge.from === 'repository:workspaceRoot' && edge.to === 'package:nestedRepo:npm'),
    false,
    'a parent repository must not be given containment edges over packages in a nested repository',
  );
  assert.ok(result.dependencyGraph.edges.some((edge) => (
    edge.kind === 'depends_on'
    && edge.from === 'package:demoFolder:npm'
    && edge.to === 'package:nestedRepo:npm'
    && edge.confidence === 'medium'
    && edge.resolution === 'internal_name_match'
  )));

  const nestedRisk = result.risks.find((risk) => risk.id === 'nested_repository_boundaries');
  assert.ok(nestedRisk);
  assert.equal(nestedRisk.confirmationStepId, 'confirm_repository_boundaries');
  assert.deepEqual(nestedRisk.evidence, ['vendor/widget#nested_inside:.']);
  assert.equal(nestedRisk.requiresOwnerConfirmation, true);
  assert.equal(
    result.confirmation.steps.find((step) => step.id === 'confirm_repository_boundaries').required,
    true,
  );
  const boundaryTask = result.proposedTeam.tasks.find((task) => task.id === 'confirm_repository_boundaries');
  assert.ok(boundaryTask.proposedRoleIds.includes('repository_maintainer'));
  assert.equal(JSON.stringify(result).includes(ECHO), false);
});

test('reports an unknown stack explicitly with missing capabilities, unknowns and confirmation steps', () => {
  const result = buildOnboardingDiscovery({
    scope: { authorizedFolderIds: ['folder-notes'] },
    folders: [{
      id: 'folder-notes',
      path: 'notes',
      files: [
        file('README.md', `# ${ECHO}_README`),
        file('docs/plan.txt', `${ECHO}_PLAN`),
        file('assets/logo.png', 'binary'),
      ],
    }],
  });

  assert.equal(result.stack.primary, 'unknown');
  assert.equal(result.stack.confidence, 'unknown');
  assert.deepEqual(result.stack.languages, []);
  assert.deepEqual(result.stack.frameworks, []);
  assert.deepEqual(result.stack.testRunners, []);
  assert.deepEqual(result.stack.packageManagers.detected, []);
  assert.equal(result.stack.packageManagers.selected, null);
  assert.equal(result.stack.packageManagers.assumedDefaultForUnmanagedJavaScript, null);
  assert.equal(result.summary.packageCount, 0);
  assert.equal(result.summary.isMonorepo, false);
  assert.equal(result.summary.folderCount, 1);
  assert.equal(result.summary.languageCount, 0);
  assert.equal(result.summary.frameworkCount, 0);
  assert.equal(result.repositoryBoundaries.length, 0);
  assert.deepEqual(result.packages, []);
  assert.deepEqual(result.commands.test, []);
  assert.deepEqual(result.commands.build, []);
  assert.equal(result.dependencyGraph.summary.nodeCount, 0);
  assert.equal(result.dependencyGraph.summary.edgeCount, 0);

  const missingIds = result.missingCapabilities.map((item) => item.id);
  for (const id of ['stack_detection', 'test_command', 'build_command', 'dependency_manifest', 'repository_boundary']) {
    assert.ok(missingIds.includes(id), `expected missing capability ${id}`);
  }
  const stackGap = result.missingCapabilities.find((item) => item.id === 'stack_detection');
  assert.equal(stackGap.severity, 'high');
  assert.equal(stackGap.confirmationStepId, 'confirm_stack_assumptions');
  assert.deepEqual(stackGap.suggestedRoleIds, ['owner', 'tech_lead']);

  const riskIds = result.risks.map((risk) => risk.id);
  assert.ok(riskIds.includes('stack_unknown'));
  assert.equal(riskIds.includes('script_execution_requires_owner_review'), false);
  assert.ok(result.risks.every((risk) => risk.confirmationStepId));
  for (const token of [
    'stack_not_detected',
    'framework_not_detected',
    'test_command_not_detected',
    'build_command_not_detected',
    'dependency_manifest_not_detected',
    'repository_boundary_not_declared',
  ]) {
    assert.ok(result.unknowns.includes(token), `expected unknown token ${token}`);
  }
  const stackFinding = result.lowConfidenceFindings.find((item) => item.id === 'stack');
  assert.equal(stackFinding.confidence, 'unknown');
  assert.equal(stackFinding.confirmationStepId, 'confirm_stack_assumptions');
  assert.ok(result.lowConfidenceFindings.some((item) => item.id === 'repository_boundaries' && item.confidence === 'unknown'));
  assert.equal(result.confirmation.steps.find((step) => step.id === 'confirm_stack_assumptions').required, true);
  assert.equal(result.confirmation.steps.find((step) => step.id === 'approve_discovered_script_execution').required, false);
  assert.equal(
    result.proposedTeam.tasks.some((task) => task.id === 'approve_discovered_script_execution'),
    false,
  );
  const resolveTask = result.proposedTeam.tasks.find((task) => task.id === 'resolve_missing_capabilities');
  assert.ok(resolveTask);
  assert.ok(resolveTask.proposedRoleIds.includes('owner'));
  assert.equal(resolveTask.proposedRoleIds.includes('qa_engineer'), true);
  assert.equal(result.confirmation.currentStepId, 'confirm_authorized_scope');
  assert.equal(result.readOnly, true);
  assert.equal(result.executesScripts, false);
  assert.equal(JSON.stringify(result).includes(ECHO), false);
});

test('marks low-confidence findings explicitly for weak language evidence and an assumed npm package manager', () => {
  const assumed = buildOnboardingDiscovery({
    scope: { authorizedFolderIds: ['folder-nolock'] },
    folders: [{
      id: 'folder-nolock',
      path: 'apps/nolock',
      repositoryRoot: true,
      files: [
        jsonFile('package.json', {
          name: 'nolock-app',
          scripts: { test: `node --test ${ECHO}_BODY` },
        }),
        file('src/index.js', `export const ok = true; // ${ECHO}_SOURCE`),
      ],
    }],
  });

  assert.equal(assumed.stack.primary, 'javascript');
  assert.deepEqual(assumed.stack.packageManagers.detected, []);
  assert.equal(assumed.stack.packageManagers.selected, null);
  assert.equal(assumed.stack.packageManagers.assumedDefaultForUnmanagedJavaScript, 'npm');
  const nolockPkg = assumed.packages[0];
  assert.deepEqual(nolockPkg.manager, {
    id: null,
    source: 'unknown',
    confidence: 'unknown',
    conflict: false,
    assumedForCommands: 'npm',
  });
  assert.equal(assumed.commands.test.length, 1);
  assert.equal(assumed.commands.test[0].command, 'npm run test');
  assert.equal(assumed.commands.test[0].confidence, 'low');
  assert.equal(assumed.commands.test[0].confidenceBasis, 'package_manager_assumed_npm');
  assert.equal(assumed.commands.test[0].executed, false);
  assert.ok(assumed.missingCapabilities.some((item) => item.id === 'package_manager'));
  const risk = assumed.risks.find((item) => item.id === 'package_manager_not_detected');
  assert.ok(risk);
  assert.equal(risk.severity, 'low');
  assert.deepEqual(risk.evidence, ['apps/nolock/package.json#package_manager_unconfirmed']);
  const findingIds = assumed.lowConfidenceFindings.map((item) => item.id);
  assert.ok(findingIds.includes('package_manager:package:folder-nolock:npm'));
  assert.ok(findingIds.includes('command:command:test:npm:folder-nolock:test'));
  assert.ok(assumed.unknowns.includes('package_manager_not_detected'));
  assert.ok(assumed.unknowns.includes('package_manager_assumed_npm'));
  assert.ok(assumed.lowConfidenceFindings.find((item) => item.id === 'command:command:test:npm:folder-nolock:test').confidence === 'low');
  assert.equal(JSON.stringify(assumed).includes(ECHO), false);

  const snippet = buildOnboardingDiscovery({
    scope: { authorizedFolderIds: ['folder-snippet'] },
    folders: [{
      id: 'folder-snippet',
      path: 'snippet',
      files: [file('snippet.py', `print("${ECHO}")`)],
    }],
  });
  assert.equal(snippet.stack.primary, 'python');
  assert.equal(snippet.stack.confidence, 'low');
  assert.equal(snippet.stack.languages.length, 1);
  assert.equal(snippet.stack.languages[0].confidence, 'low');
  assert.equal(snippet.stack.languages[0].sourceFileCount, 1);
  assert.equal(snippet.lowConfidenceFindings.find((item) => item.id === 'stack').confidence, 'low');
  assert.equal(snippet.lowConfidenceFindings.find((item) => item.id === 'language:python').confidence, 'low');
  assert.ok(snippet.unknowns.includes('stack_confidence_low'));
  assert.ok(snippet.risks.some((item) => item.id === 'stack_low_confidence'));
  assert.ok(snippet.missingCapabilities.some((item) => item.id === 'dependency_manifest'));
  assert.deepEqual(snippet.commands.test, []);
  assert.equal(snippet.confirmation.steps.find((step) => step.id === 'approve_discovered_script_execution').required, false);
  assert.equal(JSON.stringify(snippet).includes(ECHO), false);
});

test('drops unauthorized and restricted folders/files before validation and keeps them undiscoverable', () => {
  const restrictedSentinel = `${ECHO}_RESTRICTED`;
  const input = {
    scope: {
      authorizedFolderIds: ['folder-public', 'folder-restricted', 'folder-project'],
      restrictedFolderIds: ['folder-restricted'],
      restrictedProjectIds: ['project-secret'],
    },
    folders: [
      {
        id: 'folder-public',
        path: 'public-app',
        repositoryRoot: true,
        files: [
          jsonFile('package.json', { name: 'public-app', scripts: { test: 'node --test' } }),
          file('src/index.js', `export const ok = true; // ${ECHO}_PUBLIC_SOURCE`),
          { restricted: true, path: `/Users/${restrictedSentinel}_HOME/secret.ts`, content: 42 },
          { projectId: 'project-secret', path: `clinic/${restrictedSentinel}_FILE.ts`, content: `${restrictedSentinel}_FILE_CONTENT` },
          { path: 'src/link.ts', kind: 'symlink' },
        ],
      },
      {
        id: 'folder-restricted',
        path: `/Users/${restrictedSentinel}_ABSOLUTE/clinic`,
        projectId: 'project-clinic',
        boundary: 'not-a-real-boundary',
        files: [
          { path: `/Users/${restrictedSentinel}_ABSOLUTE/file.py`, content: 42 },
          jsonFile('package.json', {
            name: `${restrictedSentinel}_PACKAGE`,
            scripts: { test: `${restrictedSentinel}_COMMAND` },
            dependencies: { django: '5.0.0' },
          }),
          file('app.py', `${restrictedSentinel}_PY`),
        ],
      },
      {
        id: 'folder-project',
        path: 'project-app',
        projectId: 'project-secret',
        repositoryRoot: true,
        files: [
          jsonFile('package.json', {
            name: `${restrictedSentinel}_PROJECT_PACKAGE`,
            scripts: { test: `${restrictedSentinel}_PROJECT_COMMAND` },
            dependencies: { react: '^18.2.0' },
          }),
          file('src/secret.tsx', `${restrictedSentinel}_SOURCE`),
        ],
      },
      {
        id: 'folder-not-allowlisted',
        path: 'not-allowlisted',
        files: [
          jsonFile('package.json', { name: `${restrictedSentinel}_UNLISTED` }),
          file('pyproject.toml', '[project]\nname = "unlisted"\n'),
        ],
      },
      // Garbage record with the restricted id: excluded before any validation.
      { id: 'folder-restricted', path: '/', bogus: true },
    ],
  };

  const result = buildOnboardingDiscovery(input);

  assert.equal(result.summary.folderCount, 1);
  assert.equal(result.scope.visibleFolderCount, 1);
  assert.equal(result.scope.opaqueExcludedFolderCount, 4);
  assert.equal(result.scope.opaqueExcludedFileCount, 2);
  assert.equal(result.safety.ignoredSymlinkCount, 1);
  assert.equal(result.scope.restrictedScopeIdsExposed, false);
  assert.equal(result.scope.restrictedScopePrecedence, true);
  assert.equal(result.scope.ownershipGrantsVisibility, false);
  assert.deepEqual(result.scope.authorizedFolderIds, ['folder-public']);
  assert.equal(result.summary.repositoryCount, 1);
  assert.equal(result.packages.length, 1);
  assert.equal(result.packages[0].name, 'public-app');
  assert.deepEqual(result.commands.test.map((command) => command.command), ['npm run test']);
  assert.equal(result.stack.frameworks.some((entry) => entry.id === 'django'), false);
  assert.equal(result.stack.frameworks.some((entry) => entry.id === 'react'), false);
  assert.deepEqual(result.stack.languages.map((entry) => entry.id), ['javascript']);
  assert.equal(result.stack.testRunners.some((entry) => entry.id === 'pytest'), false);

  const serialized = JSON.stringify(result);
  for (const hidden of [
    restrictedSentinel,
    'folder-restricted',
    'folder-project',
    'folder-not-allowlisted',
    'project-secret',
    'project-clinic',
    'clinic/',
  ]) {
    assert.equal(serialized.includes(hidden), false, `restricted or unauthorized value leaked: ${hidden}`);
  }
  assert.equal(serialized.includes('not-allowlisted'), false);
  assert.equal(result.risks.some((risk) => /restricted|project-secret/i.test(JSON.stringify(risk))), false);
});

test('keeps secrets, raw file contents, unsafe metadata and absolute paths out of the result', () => {
  const fakeGithubToken = `ghp_${'A'.repeat(36)}`;
  const input = {
    scope: { authorizedFolderIds: ['folder-privacy'] },
    folders: [{
      id: 'folder-privacy',
      path: 'privacy-app',
      repositoryRoot: true,
      files: [
        jsonFile('package.json', {
          name: 'privacy-app',
          description: `${ECHO}_DESCRIPTION`,
          author: { name: `${ECHO}_AUTHOR` },
          homepage: `https://${ECHO}_HOST.example`,
          repository: { url: `https://${ECHO}_HOST.example/repo.git` },
          scripts: {
            test: `node --test ${ECHO}_SCRIPT_BODY`,
            deploy: `${ECHO}_IGNORED_SCRIPT`,
          },
          dependencies: {
            react: '^18.2.0',
            ['DO NOT ECHO PACKAGE']: '1.0.0',
            'left-pad': `file:/Users/${ECHO}_VERSION`,
            [fakeGithubToken]: '1.0.0',
          },
          workspaces: ['packages/*', `../${ECHO}_TRAVERSAL`],
          packageManager: `pnpm@9.0.0+sha512.${ECHO}_INTEGRITY`,
        }),
        file('README.md', `${ECHO}_README_BODY`),
        file('src/index.js', `${ECHO}_SOURCE_BODY`),
        { path: 'src/link.js', kind: 'symlink' },
      ],
    }],
  };
  const result = buildOnboardingDiscovery(input);

  assert.equal(result.packages.length, 1);
  const pkg = result.packages[0];
  assert.equal(pkg.name, 'privacy-app');
  assert.deepEqual(pkg.dependencies.map((dep) => dep.name).sort(), ['left-pad', 'react']);
  assert.equal(pkg.dependencies.find((dep) => dep.name === 'left-pad').version, null);
  assert.equal(JSON.stringify(result).includes(fakeGithubToken), false);
  assert.deepEqual(pkg.scripts, { test: ['test'], build: [] });
  assert.deepEqual(result.workspaces.roots.length, 1);
  assert.deepEqual(result.workspaces.roots[0].globs, ['packages/*']);
  assert.deepEqual(result.stack.packageManagers.detected.map((entry) => entry.id), ['pnpm']);
  assert.equal(result.commands.test.length, 1);
  assert.equal(result.commands.test[0].command, 'pnpm run test');
  assert.equal(result.commands.test[0].confidence, 'high');
  assert.equal(result.safety.ignoredSymlinkCount, 1);
  assert.ok(result.safety.omittedUnsafeFieldsCount >= 4);
  assert.equal(result.safety.rawFileContentIncluded, false);
  assert.equal(result.safety.absolutePathsAccepted, false);
  assert.equal(result.safety.discoveredScriptBodiesIncluded, false);
  assert.equal(result.safety.secretValuesIncluded, false);
  assert.equal(result.safety.commandsSynthesizedNotCopied, true);
  assert.equal(JSON.stringify(result).includes(ECHO), false);
  assert.equal(JSON.stringify(result).includes('/Users/'), false);

  const absoluteFolder = () => buildOnboardingDiscovery({
    scope: { authorizedFolderIds: ['folder-f'] },
    folders: [{ id: 'folder-f', path: `/Users/${ECHO}_HOME/project`, files: [] }],
  });
  assertErrorCode(absoluteFolder, 'invalid_folder_path');
  try {
    absoluteFolder();
  } catch (error) {
    assert.equal(error.message.includes(ECHO), false);
    assert.equal(error.message.includes('/Users'), false);
  }

  const parentTraversal = () => buildOnboardingDiscovery({
    scope: { authorizedFolderIds: ['folder-f'] },
    folders: [{ id: 'folder-f', path: 'safe', files: [{ path: `../${ECHO}_TRAVERSAL`, content: 'x' }] }],
  });
  assertErrorCode(parentTraversal, 'invalid_file_path');
  try {
    parentTraversal();
  } catch (error) {
    assert.equal(error.message.includes(ECHO), false);
  }
});

test('rejects invalid inputs and descriptors fail-closed with structured error codes', () => {
  assertErrorCode(() => buildOnboardingDiscovery(null), 'invalid_input');
  assertErrorCode(() => buildOnboardingDiscovery([]), 'invalid_input');
  assertErrorCode(() => buildOnboardingDiscovery({ folders: [] }), 'missing_scope');
  assertErrorCode(() => buildOnboardingDiscovery({ scope: {}, folders: [] }), 'empty_scope');
  assertErrorCode(() => buildOnboardingDiscovery({ scope: { authorizedFolderIds: 'folder-f' }, folders: [] }), 'invalid_scope');
  assertErrorCode(
    () => buildOnboardingDiscovery({ scope: { authorizedFolderIds: ['folder-f'] }, folders: {} }),
    'invalid_folders',
  );
  const base = (folder) => () => buildOnboardingDiscovery({
    scope: { authorizedFolderIds: ['folder-f', 'folder-g'] },
    folders: folder,
  });
  assertErrorCode(base([
    { id: 'folder-f', path: 'a' },
    { id: 'folder-f', path: 'b' },
  ]), 'duplicate_folder_id');
  assertErrorCode(base([
    { id: 'folder-f', path: 'a' },
    { id: 'folder-g', path: 'a' },
  ]), 'duplicate_folder_path');
  assertErrorCode(base([{ id: 'folder-f', path: 'a', boundary: 'galaxy' }]), 'invalid_boundary');
  assertErrorCode(base([{ id: 'folder-f', path: 'a', boundary: 'repository', repositoryRoot: false }]), 'conflicting_boundary');
  assertErrorCode(base([{ id: 'folder-f', path: 'a', files: {} }]), 'invalid_files');
  assertErrorCode(base([{ id: 'folder-f', path: 'a', files: [42] }]), 'invalid_file_descriptor');
  assertErrorCode(base([{ id: 'folder-f', path: 'a', files: [{ path: '../escape' }] }]), 'invalid_file_path');
  assertErrorCode(base([{ id: 'folder-f', path: 'a', files: [{ path: 'x.ts', kind: 'socket' }] }]), 'invalid_file_kind');
  assertErrorCode(base([{ id: 'folder-f', path: 'a', files: [{ path: 'package.json', content: 42 }] }]), 'invalid_file_content');
  assertErrorCode(base([
    { id: 'folder-f', path: 'a', files: [{ path: 'x.js' }, { path: 'x.js' }] },
  ]), 'duplicate_file_path');
  assertErrorCode(base([{ id: 'folder-f', path: 'a', files: [{ path: '.:/' }] }]), 'invalid_file_path');
  assertErrorCode(() => digestOnboardingDiscovery(null), 'invalid_result');
  assertErrorCode(() => digestOnboardingDiscovery({ schema: 'other' }), 'invalid_result');
});

test('handles malformed and unavailable manifests without throwing or leaking their content', () => {
  const malformed = buildOnboardingDiscovery({
    scope: { authorizedFolderIds: ['folder-broken'] },
    folders: [{
      id: 'folder-broken',
      path: 'broken',
      repositoryRoot: true,
      files: [
        file('package.json', `{"name":"broken","description":"${ECHO}_BROKEN_MANIFEST",`),
        file('package-lock.json', '{}'),
        file('src/index.js', 'export const ok = true;'),
      ],
    }],
  });

  assert.equal(malformed.summary.packageCount, 0);
  assert.deepEqual(malformed.commands.test, []);
  assert.deepEqual(malformed.commands.build, []);
  const risk = malformed.risks.find((item) => item.id === 'malformed_manifest');
  assert.ok(risk);
  assert.equal(risk.severity, 'medium');
  assert.deepEqual(risk.evidence, ['broken/package.json']);
  assert.equal(risk.confirmationStepId, 'confirm_stack_assumptions');
  assert.ok(malformed.unknowns.includes('manifest_parse_failure'));
  assert.equal(malformed.capabilities.dependencyManifest.detected, true);
  assert.deepEqual(malformed.capabilities.dependencyManifest.manifestPaths, ['broken/package.json']);
  assert.equal(malformed.capabilities.dependencyManifest.parsedManifestCount, 0);
  assert.equal(malformed.capabilities.dependencyManifest.malformedManifestCount, 1);
  assert.equal(malformed.capabilities.dependencyManifest.contentUnavailableCount, 0);
  assert.equal(malformed.stack.languages.some((entry) => entry.id === 'javascript'), true);
  assert.equal(JSON.stringify(malformed).includes(ECHO), false);

  const unavailable = buildOnboardingDiscovery({
    scope: { authorizedFolderIds: ['folder-empty'] },
    folders: [{
      id: 'folder-empty',
      path: 'empty-descriptor',
      repositoryRoot: true,
      files: [{ path: 'package.json' }],
    }],
  });
  const unavailableRisk = unavailable.risks.find((item) => item.id === 'manifest_content_unavailable');
  assert.ok(unavailableRisk);
  assert.equal(unavailableRisk.severity, 'low');
  assert.deepEqual(unavailableRisk.evidence, ['empty-descriptor/package.json']);
  assert.ok(unavailable.unknowns.includes('manifest_content_unavailable'));
  assert.equal(unavailable.capabilities.dependencyManifest.contentUnavailableCount, 1);
  assert.equal(unavailable.capabilities.dependencyManifest.malformedManifestCount, 0);
  assert.equal(unavailable.summary.packageCount, 0);
});

test('proposes team roles per task and requires explicit owner approval before discovered scripts execute', () => {
  const react = buildOnboardingDiscovery(reactInput());
  const team = react.proposedTeam;
  assert.equal(team.status, 'proposed_not_assigned');
  assert.equal(team.requiresOwnerConfirmation, true);
  assert.equal(team.assignmentApplied, false);
  const roleIds = team.roles.map((role) => role.id);
  assert.deepEqual(roleIds, ONBOARDING_TEAM_ROLE_IDS.filter((roleId) => roleIds.includes(roleId)));
  for (const role of team.roles) {
    assert.equal(typeof role.title, 'string');
    assert.equal(typeof role.responsibility, 'string');
    assert.ok(role.title.length > 0);
  }
  const listedRoles = new Set(roleIds);
  for (const task of team.tasks) {
    assert.equal(task.status, 'proposed');
    assert.equal(task.requiresOwnerConfirmation, true);
    assert.ok(task.proposedRoleIds.length > 0);
    assert.equal(task.proposedRoleIds.length, new Set(task.proposedRoleIds).size);
    for (const roleId of task.proposedRoleIds) assert.ok(listedRoles.has(roleId));
    assert.equal(Number.isInteger(task.order), true);
  }
  assert.deepEqual(team.tasks.map((task) => task.order), team.tasks.map((_, index) => index + 1));
  const byId = Object.fromEntries(team.tasks.map((task) => [task.id, task]));
  assert.deepEqual(byId.confirm_stack_assumptions.proposedRoleIds, ['owner', 'tech_lead', 'frontend_engineer']);
  assert.deepEqual(byId.confirm_test_plan.proposedRoleIds, ['tech_lead', 'qa_engineer', 'frontend_engineer']);
  assert.deepEqual(byId.confirm_build_plan.proposedRoleIds, ['tech_lead', 'build_release_engineer', 'frontend_engineer']);
  assert.ok(byId.review_dependency_graph.proposedRoleIds.includes('security_reviewer'));
  assert.ok(byId.confirm_repository_boundaries.proposedRoleIds.includes('repository_maintainer'));
  assert.equal(roleIds.includes('backend_engineer'), false);

  const approval = byId.approve_discovered_script_execution;
  assert.ok(approval);
  assert.equal(approval.requiresExplicitOwnerApprovalBeforeExecution, true);
  assert.equal(approval.confirmationStepId, 'approve_discovered_script_execution');
  assert.ok(approval.proposedRoleIds.includes('owner'));
  assert.ok(approval.proposedRoleIds.includes('security_reviewer'));
  assert.equal(approval.status, 'proposed');
  for (const task of team.tasks) {
    assert.equal(
      task.requiresExplicitOwnerApprovalBeforeExecution,
      task.id === 'approve_discovered_script_execution',
    );
  }
  assert.equal(react.ownerReview.required, true);
  assert.equal(react.ownerReview.automaticExecutionAllowed, false);

  const python = buildOnboardingDiscovery(pythonInput());
  const pythonRoles = python.proposedTeam.roles.map((role) => role.id);
  assert.ok(pythonRoles.includes('backend_engineer'));
  assert.equal(pythonRoles.includes('frontend_engineer'), false);
  assert.ok(pythonRoles.includes('security_reviewer'));
  assert.deepEqual(
    python.proposedTeam.tasks.find((task) => task.id === 'confirm_stack_assumptions').proposedRoleIds,
    ['owner', 'tech_lead', 'backend_engineer'],
  );
  assert.equal(python.proposedTeam.tasks.find((task) => task.id === 'approve_discovered_script_execution').requiresExplicitOwnerApprovalBeforeExecution, true);

  const unknown = buildOnboardingDiscovery({
    scope: { authorizedFolderIds: ['folder-notes'] },
    folders: [{ id: 'folder-notes', path: 'notes', files: [file('README.md', `# ${ECHO}`)] }],
  });
  const unknownRoles = unknown.proposedTeam.roles.map((role) => role.id);
  assert.equal(unknownRoles.includes('frontend_engineer'), false);
  assert.equal(unknownRoles.includes('backend_engineer'), false);
  assert.equal(unknown.proposedTeam.tasks.some((task) => task.id === 'approve_discovered_script_execution'), false);
  const resolve = unknown.proposedTeam.tasks.find((task) => task.id === 'resolve_missing_capabilities');
  assert.ok(resolve.proposedRoleIds.includes('owner'));
  assert.ok(resolve.proposedRoleIds.includes('qa_engineer'));
  assert.ok(resolve.proposedRoleIds.includes('build_release_engineer'));
  assert.equal(JSON.stringify(team).includes('assignee'), false);
});

test('is deterministic, deeply frozen, input-immutable and digest-verifiable', () => {
  const input = monorepoInput();
  const before = JSON.stringify(input);
  const first = buildOnboardingDiscovery(input);
  assert.equal(JSON.stringify(input), before, 'input must not be mutated');

  const second = buildOnboardingDiscovery(reorderInput(input));
  assert.deepEqual(second, first, 'reordering folders and files must yield a byte-equivalent DTO');
  assert.equal(second.digest, first.digest);
  assert.match(first.digest, /^[0-9a-f]{64}$/);
  assert.equal(digestOnboardingDiscovery(first), first.digest);
  assert.equal(digestOnboardingDiscovery(second), second.digest);
  assert.notEqual(digestOnboardingDiscovery({ ...first, readOnly: false }), first.digest);
  assertDeepFrozen(first);
  assertDeepFrozen(second);

  assert.equal(first.schema, 'shall.onboardingDiscovery.v1');
  assert.equal(first.version, 1);
  assert.deepEqual(Object.keys(first).sort(), [
    'automatic',
    'capabilities',
    'commands',
    'confirmation',
    'dependencyGraph',
    'digest',
    'effects',
    'executesScripts',
    'lowConfidenceFindings',
    'missingCapabilities',
    'mode',
    'nestedRepositories',
    'ownerReview',
    'packages',
    'proposedTeam',
    'readOnly',
    'repositoryBoundaries',
    'risks',
    'safety',
    'schema',
    'scope',
    'stack',
    'summary',
    'unknowns',
    'version',
    'workspaces',
  ]);
  assert.equal(ONBOARDING_CONFIDENCE_LEVELS.every((level) => Number.isInteger(ONBOARDING_CONFIDENCE_RANK[level])), true);
  assert.ok(Object.isFrozen(ONBOARDING_DISCOVERY_EFFECTS));
  assert.ok(Object.isFrozen(ONBOARDING_OWNER_REVIEW));
  assert.ok(Object.isFrozen(ONBOARDING_CONFIRMATION_STEP_IDS));
  assert.ok(Object.isFrozen(ONBOARDING_TEAM_ROLE_IDS));
});

test('never executes discovered scripts: source is pure and commands stay descriptor-only', () => {
  const sourcePath = fileURLToPath(new URL('../src/onboardingDiscovery.js', import.meta.url));
  const source = readFileSync(sourcePath, 'utf8');
  assert.equal(/Date\.now/.test(source), false);
  assert.equal(/new Date\s*\(/.test(source), false);
  assert.equal(/Math\.random/.test(source), false);
  assert.equal(/node:(fs|net|http|https|dgram|tls|child_process|worker_threads)/.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/\brequire\s*\(/.test(source), false);
  assert.equal(/setTimeout|setInterval|setImmediate/.test(source), false);
  assert.equal(/\bprocess\./.test(source), false);
  assert.equal(/(?<![.\w])(?:exec|execFile|execSync|spawn|spawnSync|fork)\s*\(/.test(source), false);
  assert.equal(/\beval\s*\(/.test(source), false);
  assert.equal(/node:crypto/.test(source), true);
  const exportedFunctions = Object.keys(onboardingDiscoveryModule)
    .filter((key) => typeof onboardingDiscoveryModule[key] === 'function')
    .sort();
  assert.deepEqual(exportedFunctions, ['OnboardingDiscoveryError', 'buildOnboardingDiscovery', 'digestOnboardingDiscovery']);

  const result = buildOnboardingDiscovery(reactInput());
  for (const command of [...result.commands.test, ...result.commands.build]) {
    assert.equal(command.executed, false);
    assert.equal(command.approved, false);
    assert.equal(command.requiresOwnerReview, true);
    assert.equal(command.confirmationStepId, 'approve_discovered_script_execution');
  }
  assert.equal(result.executesScripts, false);
  assert.equal(result.automatic, false);
  assert.equal(result.effects.readOnly, true);
  assert.equal(result.effects.executesScripts, false);
  assert.equal(result.effects.executesCommands, false);
  assert.equal(result.effects.filesWritten, false);
  assert.equal(result.effects.networkAccessed, false);
  assert.equal(result.effects.userConfirmed, false);
  assert.deepEqual(Object.keys(result.effects).sort(), [
    'executesCommands',
    'executesScripts',
    'filesWritten',
    'networkAccessed',
    'readOnly',
    'userConfirmed',
  ]);
  assert.equal(result.safety.discoveredScriptBodiesIncluded, false);
  assert.equal(result.safety.commandsSynthesizedNotCopied, true);
  assert.equal(JSON.stringify(result).includes('vite'), true, 'the sanitized command uses only the allowlisted script name');
  assert.equal(JSON.stringify(result).includes(ECHO), false);
});
