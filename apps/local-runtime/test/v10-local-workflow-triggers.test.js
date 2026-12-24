// LOCAL-FIRST-WORKFLOWS: offline, keychain-free tests for the dormant
// workflow-trigger contract and scripts/ci/verify-workflow-triggers.mjs.
// No network, GitHub CLI, runner, Keychain, device or credential access.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DORMANT_EVENT,
  FORBIDDEN_TRIGGERS,
  FROZEN_RELEASE_APPROVAL,
  REQUIRED_WORKFLOWS,
  verifyWorkflows,
  validateWorkflowText,
} from '../../../scripts/ci/verify-workflow-triggers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const WORKFLOWS_DIR = path.join(ROOT, '.github', 'workflows');
const SCRIPT = path.join(ROOT, 'scripts', 'ci', 'verify-workflow-triggers.mjs');
const read = (file) => readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8');
const ciText = read('ci.yml');
const hygieneText = read('ci-hygiene.yml');
const securityText = read('security.yml');
const releaseText = read('release.yml');

const ON_MARKER = 'on:\n  workflow_dispatch:\n';

/** Add sibling trigger entries under the workflow's top-level on: mapping. */
function withExtraTriggers(text, extraLines) {
  assert.ok(text.includes(ON_MARKER), 'fixture has the manual-only on: block');
  return text.replace(ON_MARKER, `on:\n${extraLines}  workflow_dispatch:\n`);
}

function withTempWorkflowDir(files, fn) {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'shall-workflow-triggers-'));
  try {
    const dir = path.join(tempRoot, '.github', 'workflows');
    mkdirSync(dir, { recursive: true });
    for (const [file, content] of Object.entries(files)) writeFileSync(path.join(dir, file), content);
    return fn(tempRoot);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

test('repo workflows: all four are workflow_dispatch-only and the validator reports a clean event matrix', () => {
  const result = verifyWorkflows(ROOT);
  assert.equal(result.ok, true, JSON.stringify(result.violations));
  assert.equal(result.mode, 'local-first-dormant');
  assert.equal(result.expectedEvent, DORMANT_EVENT);
  assert.deepEqual(result.requiredWorkflows, REQUIRED_WORKFLOWS);
  assert.deepEqual(Object.keys(result.matrix).sort(), [...REQUIRED_WORKFLOWS].sort());
  for (const file of REQUIRED_WORKFLOWS) {
    assert.deepEqual(result.matrix[file], ['workflow_dispatch'], file);
    const workflow = result.workflows.find((item) => item.file === file);
    assert.equal(workflow.manualOnly, true, file);
    assert.equal(workflow.ok, true, file);
  }
  assert.equal(result.violations.length, 0);
  assert.deepEqual(result.violations, []);
});

test('direct automatic triggers are rejected for every required workflow', () => {
  const cases = [
    ['push', '  push:\n    branches: [main]\n'],
    ['pull_request', '  pull_request:\n'],
    ['pull_request_target', '  pull_request_target:\n'],
    ['schedule', "  schedule:\n    - cron: '23 * * * *'\n"],
    ['repository_dispatch', '  repository_dispatch:\n'],
    ['release', '  release:\n    types: [published]\n'],
    ['workflow_run', '  workflow_run:\n    workflows: [ci]\n'],
    ['create', '  create:\n'],
    ['issues', '  issues:\n'],
    ['workflow_call', '  workflow_call:\n'],
  ];
  assert.deepEqual(
    cases.map(([trigger]) => trigger),
    FORBIDDEN_TRIGGERS,
    'the covered trigger list matches the exported steer list',
  );

  for (const file of REQUIRED_WORKFLOWS) {
    const text = read(file);
    for (const [trigger, extraLines] of cases) {
      const result = validateWorkflowText(file, withExtraTriggers(text, extraLines));
      assert.equal(result.ok, false, `${file}: ${trigger}`);
      assert.ok(
        result.violations.some(
          (violation) =>
            violation.code === 'forbidden-trigger' && violation.message.includes(`"${trigger}"`),
        ),
        `${file}: ${trigger} must be reported as forbidden-trigger`,
      );
      if (trigger === 'schedule') {
        assert.ok(
          result.violations.some((violation) => violation.code === 'cron-line'),
          `${file}: schedule must also be caught by the cron-line scan`,
        );
      }
    }
  }
});

test('indirect trigger spellings are caught: inline scalar, flow list, flow map, quoted key, sequence', () => {
  const mutants = [
    ['inline scalar', ciText.replace(ON_MARKER, 'on: push\n')],
    ['flow list', ciText.replace(ON_MARKER, 'on: [workflow_dispatch, pull_request]\n')],
    [
      'flow map',
      ciText.replace(ON_MARKER, 'on: { workflow_dispatch: {}, pull_request: {} }\n'),
    ],
    ['quoted key', withExtraTriggers(ciText, '  "pull_request":\n')],
    ['sequence', ciText.replace(ON_MARKER, 'on:\n  - workflow_dispatch\n  - schedule\n')],
  ];
  for (const [label, text] of mutants) {
    const result = validateWorkflowText('ci.yml', text);
    assert.equal(result.ok, false, label);
    assert.ok(
      result.violations.some((violation) => violation.code === 'forbidden-trigger'),
      label,
    );
  }
  const missingManual = validateWorkflowText('ci.yml', ciText.replace(ON_MARKER, 'on: push\n'));
  assert.ok(missingManual.violations.some((violation) => violation.code === 'missing-manual-trigger'));
});

test('comments and run-script text are not mistaken for triggers or cron lines', () => {
  const commented = ciText.replace(
    ON_MARKER,
    [
      '# on: push',
      '# schedule:',
      "#   - cron: '23 * * * *'",
      '# pull_request_target:',
      '# workflow_call:',
      'on:',
      '  workflow_dispatch:',
      '',
    ].join('\n'),
  );
  assert.equal(
    validateWorkflowText('ci.yml', commented).violations.some(
      (violation) => violation.code === 'forbidden-trigger' || violation.code === 'cron-line',
    ),
    false,
    'comment-only trigger words do not count',
  );

  const scripted = `${commented}
  harmless-echo:
    name: harmless-echo
    runs-on: ubuntu-latest
    steps:
      - name: mentions only
        run: |
          echo "push pull_request schedule workflow_call repository_dispatch"
          echo "cron: 23 * * * *"
          echo "git tag v1 is only text"
`;
  const result = validateWorkflowText('ci.yml', scripted);
  assert.equal(result.ok, true, JSON.stringify(result.violations));
  assert.deepEqual(result.triggers, ['workflow_dispatch']);
});

test('job-level reusable workflow callers are rejected while step-level action uses remain allowed', () => {
  for (const [label, ref] of [
    ['external', 'octo-org/shared/.github/workflows/build.yml@main'],
    ['external pinned ref', 'octo-org/shared/.github/workflows/build.yml@0123456789abcdef'],
    ['local', './.github/workflows/other.yml'],
  ]) {
    const text = `${ciText}\n  reusable-caller:\n    uses: ${ref}\n`;
    const result = validateWorkflowText('ci.yml', text);
    assert.equal(result.ok, false, label);
    assert.ok(
      result.violations.some(
        (violation) =>
          violation.code === 'reusable-workflow-caller' && violation.message.includes(ref),
      ),
      label,
    );
  }

  // The real workflows pin step actions with `- uses: actions/...`; the
  // reusable-caller check must not flag those action pins.
  assert.match(ciText, /- uses: actions\/checkout@v7/);
  assert.equal(
    validateWorkflowText('ci.yml', ciText).violations.some(
      (violation) => violation.code === 'reusable-workflow-caller',
    ),
    false,
  );
});

test('release.yml rejects tag/publish commands and publishing actions but not comments', () => {
  const guardMarker = '      - name: Frozen-release approval guard (fail closed)\n';
  assert.ok(releaseText.includes(guardMarker));

  for (const command of [
    'git tag v1.2.3',
    'git push origin --tags',
    'npm publish',
    'gh release create v1.2.3',
    'docker push example/image:latest',
  ]) {
    const mutated = releaseText.replace(
      guardMarker,
      `      - name: Illegal publish command\n        run: ${command}\n${guardMarker}`,
    );
    const result = validateWorkflowText('release.yml', mutated);
    assert.equal(result.ok, false, command);
    assert.ok(
      result.violations.some((violation) => violation.code === 'release-tag-or-publish'),
      command,
    );
  }

  const actionMutated = releaseText.replace(
    guardMarker,
    `      - uses: softprops/action-gh-release@v2\n${guardMarker}`,
  );
  assert.ok(
    validateWorkflowText('release.yml', actionMutated).violations.some(
      (violation) => violation.code === 'release-tag-or-publish',
    ),
  );

  const commented = releaseText.replace(
    guardMarker,
    `      # never run npm publish, git tag or gh release create here\n${guardMarker}`,
  );
  assert.equal(validateWorkflowText('release.yml', commented).ok, true);
});

test('release.yml keeps the frozen-release approval inputs and fail-closed guard', () => {
  assert.match(releaseText, /^\s+approval:\s*$/m);
  assert.match(releaseText, /^\s+approved_sha:\s*$/m);
  assert.match(releaseText, /default: not-approved/);
  assert.ok(releaseText.includes(FROZEN_RELEASE_APPROVAL));
  assert.match(
    releaseText,
    new RegExp(
      `^\\s+if: \\$\\{\\{ inputs\\.approval == '${FROZEN_RELEASE_APPROVAL}' \\}\\}$`,
      'm',
    ),
  );
  assert.match(releaseText, /RELEASE_APPROVAL: \$\{\{ inputs\.approval \}\}/);
  assert.match(releaseText, /APPROVED_SHA: \$\{\{ inputs\.approved_sha \}\}/);
  assert.match(releaseText, /exit 1/);
  assert.equal(validateWorkflowText('release.yml', releaseText).ok, true);

  const ifLine = `    if: \${{ inputs.approval == '${FROZEN_RELEASE_APPROVAL}' }}\n`;
  assert.ok(releaseText.includes(ifLine));
  const withoutIf = releaseText.replace(ifLine, '');
  assert.ok(
    validateWorkflowText('release.yml', withoutIf).violations.some(
      (violation) => violation.code === 'release-approval-guard',
    ),
    'removing the exact-token job gate is rejected',
  );

  const wrongToken = releaseText.replace(ifLine, "    if: ${{ inputs.approval != 'not-approved' }}\n");
  assert.ok(
    validateWorkflowText('release.yml', wrongToken).violations.some(
      (violation) => violation.code === 'release-approval-guard',
    ),
    'a loose approval comparison is rejected',
  );

  const withoutShaInput = releaseText.replace(/^\s+approved_sha:\s*$[\s\S]*?^\s+type: string\s*$/m, '');
  assert.ok(
    validateWorkflowText('release.yml', withoutShaInput).violations.some(
      (violation) => violation.code === 'release-approval-guard',
    ),
    'removing the frozen-SHA input is rejected',
  );
});

test('CLI prints the JSON event matrix for manual-only fixtures and exits non-zero after a mutation', () => {
  withTempWorkflowDir(
    {
      'ci.yml': ciText,
      'ci-hygiene.yml': hygieneText,
      'security.yml': securityText,
      'release.yml': releaseText,
    },
    (tempRoot) => {
      const ok = spawnSync(process.execPath, [SCRIPT, '--root', tempRoot, '--json'], {
        encoding: 'utf8',
      });
      assert.equal(ok.status, 0, ok.stderr);
      const report = JSON.parse(ok.stdout);
      assert.equal(report.ok, true);
      assert.deepEqual(report.matrix, {
        'ci-hygiene.yml': ['workflow_dispatch'],
        'ci.yml': ['workflow_dispatch'],
        'release.yml': ['workflow_dispatch'],
        'security.yml': ['workflow_dispatch'],
      });
      assert.equal(report.violations.length, 0);

      writeFileSync(
        path.join(tempRoot, '.github', 'workflows', 'ci.yml'),
        withExtraTriggers(ciText, '  push:\n    branches: [main]\n'),
      );
      const bad = spawnSync(process.execPath, [SCRIPT, '--root', tempRoot, '--json'], {
        encoding: 'utf8',
      });
      assert.equal(bad.status, 1, bad.stderr);
      const badReport = JSON.parse(bad.stdout);
      assert.equal(badReport.ok, false);
      assert.ok(
        badReport.violations.some(
          (violation) =>
            violation.code === 'forbidden-trigger' && violation.message.includes('"push"'),
        ),
      );
    },
  );
});

test('CLI resolves the repo root by default and reports missing required workflows', () => {
  const repoRun = spawnSync(process.execPath, [SCRIPT, '--json'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(repoRun.status, 0, repoRun.stderr);
  const repoReport = JSON.parse(repoRun.stdout);
  assert.equal(repoReport.ok, true);
  assert.equal(repoReport.root, ROOT);

  withTempWorkflowDir({ 'security.yml': securityText }, (tempRoot) => {
    const missing = spawnSync(process.execPath, [SCRIPT, '--root', tempRoot, '--json'], {
      encoding: 'utf8',
    });
    assert.equal(missing.status, 1, missing.stderr);
    const report = JSON.parse(missing.stdout);
    assert.equal(report.ok, false);
    for (const file of ['ci.yml', 'ci-hygiene.yml', 'release.yml']) {
      assert.ok(
        report.violations.some(
          (violation) => violation.code === 'missing-workflow' && violation.file === file,
        ),
        file,
      );
    }
    assert.deepEqual(report.matrix['security.yml'], ['workflow_dispatch']);
  });
});
