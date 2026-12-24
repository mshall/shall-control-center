// Focused, offline tests for the VANTHOR legacy-brand regression guard.
// Every fixture is a tiny synthetic directory (or git repo) under the OS temp
// dir; the real repository is never scanned here and no network is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWLIST_SCHEMA,
  GUARD_SCHEMA,
} from '../../../scripts/branding/check-legacy-branding.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const GUARD = path.join(ROOT, 'scripts/branding/check-legacy-branding.mjs');
const ALLOWLIST_REL = 'scripts/branding/allowlist.json';

const LEGACY_FORMS = [
  'Shall Control Center',
  'ShallControlCenter',
  'shall-control-center',
  'shall_control_center',
  'shallControlCenter',
  'SHALL_CONTROL_CENTER',
];

function write(root, rel, contents) {
  const target = path.join(root, rel);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, contents);
}

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

function runGuard(args = []) {
  const result = spawnSync(process.execPath, [GUARD, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function parseJson(result) {
  return JSON.parse(result.stdout);
}

function makeFixture({
  files = {},
  allowlist = { schema: ALLOWLIST_SCHEMA, entries: [] },
  allowlistText = null,
  gitRepo = false,
} = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'vanthor-brand-guard-'));
  for (const [rel, contents] of Object.entries(files)) write(root, rel, contents);
  write(root, ALLOWLIST_REL, allowlistText ?? `${JSON.stringify(allowlist, null, 2)}\n`);
  if (gitRepo) {
    git(root, ['init', '-q']);
    git(root, ['add', '-A']);
  }
  return {
    root,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

let entrySequence = 0;
function reviewedEntry(overrides = {}) {
  entrySequence += 1;
  return {
    id: `BG-${String(100 + entrySequence)}`,
    path: 'docs/history.md',
    category: 'historical-evidence',
    reason: 'Reviewed historical record that intentionally preserves the retired name.',
    owner: 'brand-migration owner',
    risk: 'Documentation only; no runtime product identity is shipped from this file.',
    migrationStrategy: 'Preserve as history; all new copy uses Vanthor only.',
    reviewCondition: 'Re-review when archive retention ends or the migration closes.',
    ...overrides,
  };
}

test('detects the six legacy identity variants, ignores founder and generic text, and emits deterministic JSON', () => {
  const falsePositives = [
    'Founder note: Shall Ahmed — here Shall is a person, not a product.',
    "Shall's notebook; shall we open the control center?",
    'Generic control and shall words; Open Control Center; Kubernetes Control Center.',
    'SCC cycles (strongly connected components) are unrelated graph terminology.',
    'ShallControlCenterClone and MyShallControlCenter and ShallControlCenterX stay outside the boundary.',
    'Shallow Control Center is not the retired identity.',
  ];
  const source = [
    ...LEGACY_FORMS.map((form) => `export const title = ${JSON.stringify(form)};`),
    ...falsePositives.map((line) => `// ${line}`),
    '',
  ].join('\n');
  const fx = makeFixture({ files: { 'src/brand.js': source } });
  const twin = makeFixture({ files: { 'src/brand.js': source } });
  try {
    const first = runGuard(['--root', fx.root, '--json']);
    assert.equal(first.status, 1, first.stderr);
    const second = runGuard(['--root', fx.root, '--json']);
    assert.equal(second.status, 1, second.stderr);
    assert.equal(first.stdout, second.stdout, 'repeated JSON runs must be byte-identical');
    assert.equal(first.stdout.includes(fx.root), false, 'JSON must not leak the absolute fixture path');

    const twinResult = runGuard(['--root', twin.root, '--json']);
    assert.equal(twinResult.status, 1, twinResult.stderr);
    assert.equal(twinResult.stdout, first.stdout, 'identical trees must yield identical JSON');

    const report = parseJson(first);
    assert.equal(report.schema, GUARD_SCHEMA);
    assert.equal(report.scan.source, 'directory-walk');
    assert.equal(report.scan.trackedOnly, false);
    assert.equal(report.summary.findings, 6);
    assert.equal(report.summary.unallowed, 6);
    assert.equal(report.summary.allowlisted, 0);
    assert.equal(report.summary.filesWithFindings, 1);
    assert.deepEqual(report.summary.variants, {
      spaced: 1,
      pascal: 1,
      kebab: 1,
      snake: 1,
      camel: 1,
      'upper-snake': 1,
      other: 0,
    });
    assert.deepEqual(report.findings.map((item) => item.match).sort(), [...LEGACY_FORMS].sort());
    assert.equal(
      report.findings.some((item) => /Ahmed|notebook|Open Control Center|Kubernetes|SCC|Shallow|Clone/.test(item.match)),
      false,
      'founder names, generic words and unrelated compound names must not be reported',
    );
    assert.ok(report.findings.every((item) => item.path === 'src/brand.js' && item.allowlisted === false && item.allowlistId === null));
    assert.ok(report.findings.every((item) => Number.isInteger(item.line) && item.line >= 1 && Number.isInteger(item.column) && item.column >= 1));

    // Detection exit codes and the three local CLI modes.
    const summary = runGuard(['--root', fx.root]);
    assert.equal(summary.status, 1);
    assert.match(summary.stdout, /RESULT: FAIL — 6 unallowed legacy-brand finding\(s\) remain\./);
    assert.match(summary.stdout, /findings: 6 total across 1 files; 0 allowlisted, 6 unallowed/);

    const listed = runGuard(['--root', fx.root, '--list']);
    assert.equal(listed.status, 0, 'plain --list is report-only');
    assert.equal((listed.stdout.match(/^UNALLOWED /gm) || []).length, 6);
    assert.ok(LEGACY_FORMS.every((form) => listed.stdout.includes(JSON.stringify(form))));

    const strictList = runGuard(['--root', fx.root, '--list', '--check']);
    assert.equal(strictList.status, 1, '--list --check must stay strict');

    const jsonList = runGuard(['--root', fx.root, '--json', '--list']);
    assert.equal(jsonList.status, 1);
    assert.equal(jsonList.stdout, first.stdout, '--json output does not depend on --list');
  } finally {
    fx.cleanup();
    twin.cleanup();
  }
});

test('reviewed allowlist covers explicit historical, migration, security and compatibility exceptions only', () => {
  const files = {
    'docs/CHANGELOG.md': '# Changelog\n\n- v0.1 released as Shall Control Center.\n',
    'docs/migration/legacy-name.md': '# Migration\n\nRename shall-control-center to Vanthor.\n',
    'tests/security/legacy-fixture.txt': 'security fixture only: shall_control_center\n',
    'tests/compat/legacy-alias.txt': 'compat fixture only: SHALL_CONTROL_CENTER\n',
    'src/ui/copy.js': "export const productTitle = 'ShallControlCenter';\n",
  };
  const entries = [
    reviewedEntry({
      id: 'BG-101',
      path: 'docs/CHANGELOG.md',
      category: 'historical-evidence',
      variant: 'spaced',
    }),
    reviewedEntry({
      id: 'BG-102',
      path: 'docs/migration/legacy-name.md',
      category: 'migration',
      variant: 'kebab',
      expires: '2999-12-31',
    }),
    reviewedEntry({
      id: 'BG-103',
      path: 'tests/security/legacy-fixture.txt',
      category: 'security-exception',
      variant: 'snake',
    }),
    reviewedEntry({
      id: 'BG-104',
      path: 'tests/compat/legacy-alias.txt',
      category: 'compatibility-fixture',
      variant: 'upper-snake',
    }),
  ];
  const fx = makeFixture({ files, allowlist: { schema: ALLOWLIST_SCHEMA, entries } });
  try {
    const first = runGuard(['--root', fx.root, '--json']);
    assert.equal(first.status, 1, first.stderr);
    const report = parseJson(first);
    assert.equal(report.summary.findings, 5);
    assert.equal(report.summary.allowlisted, 4);
    assert.equal(report.summary.unallowed, 1);
    assert.equal(report.summary.filesWithUnallowedFindings, 1);
    assert.equal(report.summary.allowlistMatchedEntries, 4);
    assert.equal(report.summary.allowlistUnusedEntries, 0);
    assert.equal(report.summary.allowlistErrors, 0);
    assert.deepEqual(report.allowlist.unusedEntryIds, []);
    assert.equal(report.allowlist.matchedEntries, 4);
    assert.deepEqual(Array.from(new Set(report.findings.filter((item) => item.allowlisted).map((item) => item.allowlistId))).sort(), [
      'BG-101', 'BG-102', 'BG-103', 'BG-104',
    ]);
    assert.deepEqual(
      report.findings.filter((item) => !item.allowlisted).map((item) => [item.path, item.match]),
      [['src/ui/copy.js', 'ShallControlCenter']],
    );
    assert.equal(report.summary.allowlistCategories.migration, 1);
    assert.equal(report.summary.allowlistCategories['security-exception'], 1);
    assert.equal(report.summary.allowlistCategories['compatibility-fixture'], 1);
    assert.equal(report.summary.allowlistCategories['historical-evidence'], 1);
    assert.equal(report.summary.allowlistCategories['guard-self-test'], 0);

    const listed = runGuard(['--root', fx.root, '--list']);
    assert.equal(listed.status, 0);
    assert.equal((listed.stdout.match(/^ALLOWLISTED:BG-10[1-4] /gm) || []).length, 4);
    assert.match(listed.stdout, /^UNALLOWED src\/ui\/copy\.js:/m);

    // Fixing the one unallowed legacy use makes the guard pass while explicit
    // reviewed exceptions remain reported and labelled.
    write(fx.root, 'src/ui/copy.js', "export const productTitle = 'Vanthor';\n");
    const clean = runGuard(['--root', fx.root, '--json', '--check']);
    assert.equal(clean.status, 0, clean.stderr);
    const cleanReport = parseJson(clean);
    assert.equal(cleanReport.summary.findings, 4);
    assert.equal(cleanReport.summary.allowlisted, 4);
    assert.equal(cleanReport.summary.unallowed, 0);
    assert.equal(cleanReport.summary.filesWithUnallowedFindings, 0);
    assert.equal(cleanReport.summary.allowlistErrors, 0);

    const cleanSummary = runGuard(['--root', fx.root, '--check']);
    assert.equal(cleanSummary.status, 0);
    assert.match(cleanSummary.stdout, /0 unallowed findings; 4 reviewed allowlisted finding\(s\) remain/);
  } finally {
    fx.cleanup();
  }
});

test('allowlist variant narrowing covers only the reviewed variant in an exact file', () => {
  const fx = makeFixture({
    files: {
      'docs/guide.md': 'Old: shall-control-center. Newer copy still says Shall Control Center.\n',
    },
    allowlist: {
      schema: ALLOWLIST_SCHEMA,
      entries: [
        reviewedEntry({
          id: 'BG-301',
          path: 'docs/guide.md',
          category: 'migration',
          variant: 'kebab',
        }),
      ],
    },
  });
  try {
    const result = runGuard(['--root', fx.root, '--json']);
    assert.equal(result.status, 1, result.stderr);
    const report = parseJson(result);
    assert.equal(report.summary.findings, 2);
    assert.equal(report.summary.allowlisted, 1);
    assert.equal(report.summary.unallowed, 1);
    const allowed = report.findings.find((item) => item.allowlisted);
    assert.equal(allowed.match, 'shall-control-center');
    assert.equal(allowed.variant, 'kebab');
    assert.equal(allowed.allowlistId, 'BG-301');
    const unallowed = report.findings.find((item) => !item.allowlisted);
    assert.equal(unallowed.match, 'Shall Control Center');
    assert.equal(unallowed.variant, 'spaced');
    assert.equal(unallowed.allowlistId, null);
  } finally {
    fx.cleanup();
  }
});

test('broad wildcards, directories, traversal and self-allowlisting are rejected and fail closed', () => {
  const files = { 'docs/old.md': 'The retired name was Shall Control Center.\n' };
  const badEntries = [
    reviewedEntry({ id: 'BG-201', path: '**/*.md' }),
    reviewedEntry({ id: 'BG-202', path: '*' }),
    reviewedEntry({ id: 'BG-203', path: 'docs/' }),
    reviewedEntry({ id: 'BG-204', path: '../outside.md' }),
    reviewedEntry({ id: 'BG-205', path: '/etc/passwd' }),
    reviewedEntry({ id: 'BG-206', path: ALLOWLIST_REL }),
    reviewedEntry({ id: 'BG-207', path: 'docs' }),
  ];
  const fx = makeFixture({ files, allowlist: { schema: ALLOWLIST_SCHEMA, entries: badEntries } });
  try {
    const result = runGuard(['--root', fx.root, '--json']);
    assert.equal(result.status, 2, 'an invalid allowlist must exit 2 and never allow findings');
    const report = parseJson(result);
    assert.equal(report.summary.allowlistEntries, 0);
    assert.equal(report.summary.findings, 1);
    assert.equal(report.summary.allowlisted, 0);
    assert.equal(report.summary.unallowed, 1);
    assert.equal(report.summary.allowlistErrors, badEntries.length);
    assert.equal(report.errors.length, badEntries.length);
    assert.ok(report.errors.every((error) => error.code === 'allowlist-path'));
    assert.equal(report.findings[0].allowlisted, false);
    assert.ok(report.errors.some((error) => /wildcards\/globs/.test(error.message)));
    assert.ok(report.errors.some((error) => /directories are not allowlistable/.test(error.message)));
    assert.ok(report.errors.some((error) => /allowlist file cannot allowlist itself/.test(error.message)));
    assert.ok(report.errors.some((error) => /normalized repo-relative file path/.test(error.message)));
    assert.ok(report.errors.some((error) => /absolute paths are not allowed/.test(error.message)));

    const human = runGuard(['--root', fx.root]);
    assert.equal(human.status, 2);
    assert.match(human.stdout, /RESULT: CONFIG ERROR/);
    assert.doesNotMatch(human.stdout, /RESULT: PASS/);

    // A narrow reviewed entry genuinely covering the single file passes.
    write(fx.root, ALLOWLIST_REL, `${JSON.stringify({
      schema: ALLOWLIST_SCHEMA,
      entries: [reviewedEntry({ id: 'BG-210', path: 'docs/old.md', variant: 'spaced' })],
    }, null, 2)}\n`);
    const fixed = runGuard(['--root', fx.root, '--json', '--check']);
    assert.equal(fixed.status, 0, fixed.stderr);
    const fixedReport = parseJson(fixed);
    assert.equal(fixedReport.errors.length, 0);
    assert.equal(fixedReport.summary.allowlistErrors, 0);
    assert.equal(fixedReport.summary.unallowed, 0);
    assert.equal(fixedReport.summary.allowlisted, 1);
  } finally {
    fx.cleanup();
  }
});

test('missing review metadata, unknown fields, expiry and malformed allowlists fail closed', () => {
  const files = { 'docs/old.md': 'The retired name was Shall Control Center.\n' };
  const cases = [
    {
      name: 'missing risk',
      entries: [(() => { const entry = reviewedEntry({ id: 'BG-401', path: 'docs/old.md' }); delete entry.risk; return entry; })()],
      expectedField: 'risk',
    },
    {
      name: 'too-short reason',
      entries: [reviewedEntry({ id: 'BG-402', path: 'docs/old.md', reason: 'ok' })],
      expectedField: 'reason',
    },
    {
      name: 'missing reviewCondition',
      entries: [(() => { const entry = reviewedEntry({ id: 'BG-403', path: 'docs/old.md' }); delete entry.reviewCondition; return entry; })()],
      expectedField: 'reviewCondition',
    },
    {
      name: 'unknown field',
      entries: [reviewedEntry({ id: 'BG-404', path: 'docs/old.md', allowAll: true })],
      expectedField: 'allowAll',
    },
    {
      name: 'expired',
      entries: [reviewedEntry({ id: 'BG-405', path: 'docs/old.md', expires: '2000-01-01' })],
      expectedField: 'expires',
    },
    {
      name: 'impossible date',
      entries: [reviewedEntry({ id: 'BG-406', path: 'docs/old.md', expires: '2026-02-31' })],
      expectedField: 'expires',
    },
    {
      name: 'duplicate id',
      entries: [
        reviewedEntry({ id: 'BG-407', path: 'docs/old.md', owner: '' }),
        reviewedEntry({ id: 'BG-407', path: 'docs/old.md' }),
      ],
      expectedField: 'id',
    },
    {
      name: 'bad variant',
      entries: [reviewedEntry({ id: 'BG-408', path: 'docs/old.md', variant: 'anything' })],
      expectedField: 'variant',
    },
    {
      name: 'bad category',
      entries: [reviewedEntry({ id: 'BG-409', path: 'docs/old.md', category: 'everything' })],
      expectedField: 'category',
    },
  ];
  for (const item of cases) {
    const fx = makeFixture({ files, allowlist: { schema: ALLOWLIST_SCHEMA, entries: item.entries } });
    try {
      const result = runGuard(['--root', fx.root, '--json']);
      assert.equal(result.status, 2, `${item.name} must exit 2`);
      const report = parseJson(result);
      assert.equal(report.summary.allowlistEntries, 0, `${item.name} must not leave a valid entry`);
      assert.equal(report.summary.unallowed, 1, `${item.name} must not allow the finding`);
      assert.equal(report.findings[0].allowlisted, false);
      assert.ok(
        report.errors.some((error) => error.field === item.expectedField),
        `${item.name} should report field ${item.expectedField}: ${JSON.stringify(report.errors)}`,
      );
    } finally {
      fx.cleanup();
    }
  }

  const fx = makeFixture({ files, allowlistText: '{ not valid json' });
  try {
    const malformed = runGuard(['--root', fx.root, '--json']);
    assert.equal(malformed.status, 2);
    const report = parseJson(malformed);
    assert.equal(report.summary.unallowed, 1);
    assert.ok(report.errors.some((error) => error.code === 'allowlist-json'));
  } finally {
    fx.cleanup();
  }

  const missing = makeFixture({ files });
  try {
    rmSync(path.join(missing.root, ALLOWLIST_REL));
    const result = runGuard(['--root', missing.root, '--json']);
    assert.equal(result.status, 2);
    const report = parseJson(result);
    assert.equal(report.summary.unallowed, 1);
    assert.ok(report.errors.some((error) => error.code === 'allowlist-unreadable'));
  } finally {
    missing.cleanup();
  }
});

test('git ls-files mode scans tracked files only and ignores untracked files, .git and node_modules', () => {
  const fx = makeFixture({
    files: {
      'src/clean.js': 'export const ok = true;\n',
      'docs/tracked.md': 'Tracked legacy reference: shall-control-center\n',
    },
    gitRepo: true,
  });
  try {
    write(fx.root, 'scratch/untracked.md', 'Untracked: Shall Control Center\n');
    write(fx.root, 'node_modules/dep/README.md', 'Dependency copy: ShallControlCenter\n');
    write(fx.root, '.git/notes-extra.txt', 'Git metadata: SHALL_CONTROL_CENTER\n');

    const result = runGuard(['--root', fx.root, '--json']);
    assert.equal(result.status, 1, result.stderr);
    const report = parseJson(result);
    assert.equal(report.scan.source, 'git-ls-files');
    assert.equal(report.scan.trackedOnly, true);
    assert.equal(report.scan.listed, 3, 'only the two fixture files and the allowlist are tracked');
    assert.equal(report.summary.filesScanned, 3);
    assert.equal(report.summary.findings, 1);
    assert.deepEqual(report.findings.map((item) => [item.path, item.match]), [
      ['docs/tracked.md', 'shall-control-center'],
    ]);
    assert.equal(report.findings.some((item) => /untracked|node_modules|\.git\//.test(item.path)), false);
  } finally {
    fx.cleanup();
  }
});

test('non-git directory walk skips .git, node_modules, symlinks and binary content', () => {
  const fx = makeFixture({
    files: {
      'src/app.txt': 'Legacy identity: Shall Control Center\n',
      'node_modules/dep/README.md': 'Dependency copy: ShallControlCenter\n',
      '.git/hooks/note.txt': 'Git metadata: shall-control-center\n',
      'assets/logo.png': 'Shall Control Center\n',
      'assets/blob.txt': 'ShallControlCenter\u0000binary payload\n',
    },
  });
  try {
    symlinkSync(path.join(fx.root, 'src/app.txt'), path.join(fx.root, 'linked.txt'));

    const result = runGuard(['--root', fx.root, '--json']);
    assert.equal(result.status, 1, result.stderr);
    const report = parseJson(result);
    assert.equal(report.scan.source, 'directory-walk');
    assert.equal(report.scan.trackedOnly, false);
    assert.equal(report.summary.findings, 1);
    assert.deepEqual(report.findings.map((item) => [item.path, item.match]), [
      ['src/app.txt', 'Shall Control Center'],
    ]);
    assert.equal(report.scan.skipped.symlink, 1);
    assert.ok(report.scan.skipped.binary >= 2, 'binary extension and NUL-byte content must both be skipped');
    assert.equal(report.findings.some((item) => /node_modules|\.git\/|linked\.txt|assets\//.test(item.path)), false);
  } finally {
    fx.cleanup();
  }
});
