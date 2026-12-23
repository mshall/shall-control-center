import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  UNIVERSAL_SEARCH_SCHEMA,
  UNIVERSAL_SEARCH_INDEX_SCHEMA,
  UNIVERSAL_SEARCH_VERSION,
  UNIVERSAL_SEARCH_CATEGORIES,
  UNIVERSAL_SEARCH_CATEGORY_LABELS,
  UNIVERSAL_SEARCH_FIELD_WEIGHTS,
  UNIVERSAL_SEARCH_MATCH_KINDS,
  UNIVERSAL_SEARCH_SORTS,
  UNIVERSAL_SEARCH_DEFAULTS,
  UniversalSearchError,
  normalizeSearchText,
  tokenizeSearchText,
  redactSecrets,
  isRecordAuthorizedForUniversalSearch,
  buildUniversalSearchIndex,
  searchUniversalSearch,
  universalSearch,
} from '../src/universalSearch.js';

const WS = 'ws-main';
const ALICE = 'user-alice';
const BOB = 'user-bob';
const NOW = '2026-12-23T00:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

function rec(over = {}) {
  return {
    id: 'rec-1',
    category: 'projects',
    workspaceId: WS,
    title: 'Record',
    updatedAt: NOW,
    ...over,
  };
}

function buildIndex(records, options = {}) {
  return buildUniversalSearchIndex({ records, workspaceId: WS, user: ALICE, ...options });
}

function zeroCounts() {
  return Object.fromEntries(UNIVERSAL_SEARCH_CATEGORIES.map((category) => [category, 0]));
}

function assertErrorCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof UniversalSearchError, `expected UniversalSearchError, got ${error?.name}`);
    assert.equal(error.code, code);
    return true;
  });
}

function resultIds(result) {
  return result.results.map((item) => item.id);
}

// ---------------------------------------------------------------------------
// Normalization, empty query, result shape
// ---------------------------------------------------------------------------

test('bilingual normalization folds English accents, Arabic tashkeel, letter variants and digits', () => {
  assert.equal(normalizeSearchText('  Résumé   Review  '), 'resume review');
  assert.equal(normalizeSearchText('أَحْمَد'), normalizeSearchText('احمد'));
  assert.equal(normalizeSearchText('فَاتُورَة'), normalizeSearchText('فاتوره'));
  assert.equal(normalizeSearchText('الْفَوَاتِيرِ'), 'الفواتير');
  assert.equal(normalizeSearchText('٢٠٢٦'), '2026');
  assert.equal(normalizeSearchText('۲۰۲۶'), '2026');
  assert.deepEqual(tokenizeSearchText('Invoice-2026.pdf, تقرير'), ['invoice-2026.pdf', 'تقرير']);
  assert.deepEqual(tokenizeSearchText('   '), []);
});

test('empty, blank and punctuation-only queries are safe empty results and expose no record data', () => {
  const index = buildIndex([rec({ id: 'secret-title', title: 'HiddenInvoiceTitle' })]);
  assert.equal(index.recordCount, 1);

  for (const q of ['', '   ', '!!!']) {
    const result = searchUniversalSearch(index, q);
    assert.equal(result.schema, UNIVERSAL_SEARCH_SCHEMA);
    assert.equal(result.version, UNIVERSAL_SEARCH_VERSION);
    assert.equal(result.total, 0);
    assert.equal(result.returned, 0);
    assert.equal(result.hasMore, false);
    assert.equal(result.empty, true);
    assert.equal(result.denied, false);
    assert.deepEqual(result.results, []);
    assert.deepEqual(result.groups, []);
    assert.deepEqual(result.suggestions, []);
    assert.deepEqual(result.categoryCounts, zeroCounts());
    assert.equal(result.digest.startsWith('sha256:'), true);
    assert.equal(JSON.stringify(result).includes('HiddenInvoiceTitle'), false);
    assert.ok(Object.isFrozen(result));
    assert.ok(Object.isFrozen(result.results));
  }

  const missing = searchUniversalSearch(index, undefined);
  assert.equal(missing.total, 0);
  assert.equal(missing.query, '');
});

// ---------------------------------------------------------------------------
// Ranking, scoring kinds, phrase, filters, snippets
// ---------------------------------------------------------------------------

test('English relevance ranks exact-field over exact-token/title over description over body and explains each match', () => {
  const records = [
    rec({ id: 'p1', title: 'Invoice', description: 'Core finance' }),
    rec({ id: 'p2', title: 'Invoice approval workflow', description: 'Workflow guide' }),
    rec({ id: 'p3', title: 'Finance dashboard', description: 'Invoice reconciliation guide' }),
    rec({ id: 'p4', category: 'chats', title: 'Ops notes', body: 'The invoice is discussed' }),
  ];
  const index = buildIndex(records);
  const result = searchUniversalSearch(index, 'invoice');

  assert.deepEqual(resultIds(result), ['p1', 'p2', 'p3', 'p4']);
  assert.deepEqual(result.results.map((item) => item.score), [...result.results.map((item) => item.score)].sort((a, b) => b - a));
  assert.equal(result.results[0].matchType, 'exact_field');
  assert.equal(result.results[1].matchType, 'exact');
  assert.equal(result.results[2].matchType, 'exact');
  assert.equal(result.results[3].matchType, 'exact');
  assert.deepEqual(result.results.map((item) => item.snippet.field), ['title', 'title', 'description', 'body']);

  const first = result.results[0];
  assert.equal(first.title.slice(first.highlights[0].start, first.highlights[0].end), 'Invoice');
  assert.ok(first.reasons.some((reason) => reason.field === 'title' && reason.kind === 'exact_field' && reason.weight === 24));
  assert.ok(first.reasons.some((reason) => reason.field === 'title' && reason.kind === 'exact' && reason.queryTerm === 'invoice'));

  const bodyResult = result.results[3];
  const snippetHighlight = bodyResult.snippet.highlights[0];
  assert.equal(bodyResult.snippet.text.slice(snippetHighlight.start, snippetHighlight.end), 'invoice');
  assert.ok(bodyResult.reasons.some((reason) => reason.field === 'body' && reason.queryTerm === 'invoice'));
  assert.deepEqual(result.results.map((item) => item.rank), [1, 2, 3, 4]);
  assert.equal(result.total, 4);
  assert.equal(result.categoryCounts.projects, 3);
  assert.equal(result.categoryCounts.chats, 1);
  assert.deepEqual(result.groups.map((group) => [group.key, group.count, group.total]), [['projects', 3, 3], ['chats', 1, 1]]);
  assert.deepEqual(result.groups[0].labels, { en: 'Projects', ar: 'المشاريع' });
  assert.deepEqual(result.suggestions, []);
});

test('prefix, compound-token and phrase scoring are distinct and a phrase match outranks scattered tokens', () => {
  const records = [
    rec({ id: 'a', title: 'Quarterly report archive' }),
    rec({ id: 'b', title: 'Quarterly archive report' }),
    rec({ id: 'c', title: 'Budget', description: 'Quarterly report guidance' }),
    rec({ id: 'd', category: 'tasks', title: 'Approval-workflow' }),
    rec({ id: 'e', title: 'Dashboard analytics' }),
    rec({ id: 'f', title: 'Approved budget' }),
  ];
  const index = buildIndex(records);

  const phrase = searchUniversalSearch(index, '"quarterly report"');
  assert.deepEqual(resultIds(phrase), ['a', 'b', 'c']);
  assert.ok(phrase.results[0].score > phrase.results[1].score);
  assert.ok(phrase.results[1].score > phrase.results[2].score);
  assert.equal(phrase.results[0].matchType, 'phrase');
  assert.equal(phrase.results[1].matchType, 'exact');
  assert.equal(phrase.results[2].matchType, 'phrase');
  const phraseReason = phrase.results[0].reasons.find((reason) => reason.kind === 'phrase');
  assert.ok(phraseReason);
  assert.equal(phraseReason.field, 'title');
  assert.equal(phraseReason.queryTerm, 'quarterly report');

  const token = searchUniversalSearch(index, 'workflow');
  assert.deepEqual(resultIds(token), ['d']);
  assert.equal(token.results[0].matchType, 'token');
  assert.ok(token.results[0].reasons.some((reason) => reason.kind === 'token' && reason.matchedTerm === 'workflow'));

  const hyphenPhrase = searchUniversalSearch(index, 'approval workflow');
  assert.equal(resultIds(hyphenPhrase)[0], 'd');
  assert.equal(hyphenPhrase.results[0].matchType, 'phrase');

  const prefix = searchUniversalSearch(index, 'appr');
  assert.deepEqual(new Set(resultIds(prefix)), new Set(['d', 'f']));
  for (const item of prefix.results) assert.equal(item.matchType, 'prefix');
  assert.ok(prefix.results.every((item) => item.reasons.some((reason) => reason.kind === 'prefix')));

  const exactField = searchUniversalSearch(index, 'approval-workflow');
  assert.equal(resultIds(exactField)[0], 'd');
  assert.equal(exactField.results[0].matchType, 'exact_field');
});

test('bounded typo tolerance finds misspelled English/Arabic terms and suggestions come only from the vocabulary', () => {
  const index = buildIndex([
    rec({ id: 'dash', title: 'Dashboard analytics' }),
    rec({ id: 'ar', category: 'tasks', title: 'مراجعة الفواتير الشهرية' }),
    rec({ id: 'inv', title: 'Invoice' }),
  ]);

  const typo = searchUniversalSearch(index, 'dashbord');
  assert.deepEqual(resultIds(typo), ['dash']);
  assert.equal(typo.results[0].matchType, 'typo');
  assert.ok(typo.results[0].reasons.some((reason) => reason.kind === 'typo' && reason.queryTerm === 'dashbord'));
  assert.deepEqual(typo.suggestions, [{ term: 'dashbord', suggestions: ['dashboard'] }]);

  const arabicTypo = searchUniversalSearch(index, 'الفواتر');
  assert.equal(arabicTypo.results.some((item) => item.id === 'ar'), true);
  assert.equal(arabicTypo.results[0].matchType, 'typo');

  const exact = searchUniversalSearch(index, 'dashboard');
  assert.deepEqual(exact.suggestions, []);
  assert.deepEqual(resultIds(exact), ['dash']);

  const noMatch = searchUniversalSearch(index, 'zzzzzzzz');
  assert.equal(noMatch.total, 0);
  assert.equal(noMatch.empty, true);
  assert.deepEqual(noMatch.results, []);
});

test('Arabic tashkeel, alef, ta-marbuta, article and Arabic-digit queries match; grouped labels are bilingual', () => {
  const records = [
    rec({ id: 'ar1', category: 'tasks', title: 'مُرَاجَعَةُ الْفَوَاتِيرِ الشَّهْرِيَّةِ' }),
    rec({ id: 'ar2', category: 'tasks', title: 'فاتورة المياه ٢٠٢٦' }),
    rec({ id: 'ar3', title: 'أحمد علي', body: 'خطة النشر' }),
    rec({ id: 'ar4', title: 'Résumé Review' }),
  ];
  const index = buildIndex(records);

  assert.deepEqual(resultIds(searchUniversalSearch(index, 'مراجعة الفواتير')), ['ar1']);
  assert.deepEqual(resultIds(searchUniversalSearch(index, 'مُرَاجَعَةُ الْفَوَاتِيرِ')), ['ar1']);
  assert.deepEqual(resultIds(searchUniversalSearch(index, 'فواتير')), ['ar1']);
  assert.deepEqual(resultIds(searchUniversalSearch(index, '٢٠٢٦')), ['ar2']);
  assert.deepEqual(resultIds(searchUniversalSearch(index, '2026')), ['ar2']);
  assert.deepEqual(resultIds(searchUniversalSearch(index, 'احمد')), ['ar3']);
  assert.deepEqual(resultIds(searchUniversalSearch(index, 'فاتوره')), ['ar2']);
  assert.deepEqual(resultIds(searchUniversalSearch(index, 'resume')), ['ar4']);

  const result = searchUniversalSearch(index, 'فواتير');
  assert.equal(result.results[0].matchType, 'exact');
  assert.equal(result.groups[0].key, 'tasks');
  assert.deepEqual(result.groups[0].labels, { en: 'Tasks', ar: 'المهام' });
  assert.ok(result.results[0].snippet.text.includes('مُرَاجَعَةُ'));
  assert.ok(result.results[0].snippet.highlights.length > 0);
});

test('category/type/project/tag filters compose and pagination keeps totals, ranks and groups consistent', () => {
  const records = [
    rec({ id: 'p1', title: 'Alpha project one', type: 'summary' }),
    rec({ id: 'p2', title: 'Alpha project two', type: 'project', projectId: 'proj-a' }),
    rec({ id: 'c1', category: 'chats', title: 'Alpha chat one' }),
    rec({ id: 'c2', category: 'chats', title: 'Alpha chat two', projectId: 'proj-b' }),
    rec({ id: 't1', category: 'tasks', title: 'Alpha task', type: 'runbook' }),
    rec({ id: 'f1', category: 'files', title: 'Alpha file' }),
    rec({ id: 'm1', category: 'memory', title: 'Alpha memory', tags: ['Finance', 'Core'] }),
  ];
  const index = buildIndex(records);
  const all = searchUniversalSearch(index, 'alpha');
  assert.equal(all.total, 7);
  assert.equal(all.returned, 7);

  const files = searchUniversalSearch(index, 'alpha', { categories: ['files'] });
  assert.deepEqual(resultIds(files), ['f1']);
  assert.equal(files.total, 1);
  assert.equal(files.categoryCounts.files, 1);
  for (const category of UNIVERSAL_SEARCH_CATEGORIES) {
    if (category !== 'files') assert.equal(files.categoryCounts[category], 0);
  }

  const alias = searchUniversalSearch(index, 'alpha', { category: 'project' });
  assert.deepEqual(new Set(resultIds(alias)), new Set(['p1', 'p2']));
  assert.equal(alias.total, 2);

  const types = searchUniversalSearch(index, 'alpha', { types: ['runbook'] });
  assert.deepEqual(resultIds(types), ['t1']);

  const nested = searchUniversalSearch(index, 'alpha', { filters: { categories: ['projects'], types: ['project'] } });
  assert.deepEqual(resultIds(nested), ['p2']);

  const project = searchUniversalSearch(index, 'alpha', { projectIds: ['proj-a'] });
  assert.deepEqual(resultIds(project), ['p2']);

  const tag = searchUniversalSearch(index, 'alpha', { tags: ['finance'] });
  assert.deepEqual(resultIds(tag), ['m1']);

  const page = searchUniversalSearch(index, 'alpha', { limit: 2, offset: 1 });
  assert.equal(page.total, 7);
  assert.equal(page.returned, 2);
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.results.map((item) => item.rank), [2, 3]);
  assert.deepEqual(resultIds(page), ['p2', 'c1']);
  assert.equal(page.categoryCounts.projects, 2);
  assert.equal(page.categoryCounts.chats, 2);
  assert.equal(page.categoryCounts.tasks, 1);
  assert.equal(page.categoryCounts.files, 1);
  assert.equal(page.categoryCounts.memory, 1);
  const projectGroup = page.groups.find((group) => group.key === 'projects');
  assert.equal(projectGroup.count, 1);
  assert.equal(projectGroup.total, 2);

  const lastPage = searchUniversalSearch(index, 'alpha', { limit: 2, offset: 6 });
  assert.equal(lastPage.returned, 1);
  assert.equal(lastPage.hasMore, false);
});

test('snippets are bounded, preserve original casing and expose highlight offsets in the returned text', () => {
  const body = `${'lorem ipsum '.repeat(60)}Needle in the middle ${'dolor sit '.repeat(60)}`;
  const records = [rec({ id: 'long', category: 'tasks', title: 'Long notes', body })];
  const result = searchUniversalSearch(buildIndex(records), 'needle');
  assert.equal(result.total, 1);
  const item = result.results[0];
  assert.equal(item.snippet.field, 'body');
  assert.ok(item.snippet.text.length <= UNIVERSAL_SEARCH_DEFAULTS.snippetChars + 4);
  assert.ok(item.snippet.text.includes('Needle'));
  assert.equal(item.snippet.truncatedStart, true);
  assert.equal(item.snippet.truncatedEnd, true);
  const highlight = item.snippet.highlights[0];
  assert.ok(highlight);
  assert.equal(item.snippet.text.slice(highlight.start, highlight.end), 'Needle');
  assert.equal(item.highlights.length, 0);
});

// ---------------------------------------------------------------------------
// Authorization, scope isolation, deleted/revoked, metadata-only files
// ---------------------------------------------------------------------------

test('authorization happens before indexing: unauthorized, restricted, private, deleted and revoked records leak no title, id, body or count', () => {
  const UNAUTH_ID = 'UNAUTHID_';
  const UNAUTH_TITLE = 'ZQX_UNAUTH_TITLE_SENTINEL';
  const UNAUTH_BODY = 'ZQX_UNAUTH_BODY_SENTINEL';
  const records = [
    rec({ id: 'visible-1', title: 'Visible invoice plan' }),
    rec({ id: 'alice-private-1', title: 'Alice private invoice', visibility: 'private', ownerUserId: ALICE }),
    rec({ id: 'alice-allow-1', title: 'Alice allow invoice', allowedUserIds: [ALICE] }),
    rec({ id: `${UNAUTH_ID}OTHER_WS`, workspaceId: 'ws-other', title: `${UNAUTH_TITLE} invoice`, body: UNAUTH_BODY }),
    rec({ id: `${UNAUTH_ID}RESTRICTED_BOB`, title: `${UNAUTH_TITLE} invoice`, visibility: 'restricted', allowedUserIds: [BOB], body: UNAUTH_BODY }),
    rec({ id: `${UNAUTH_ID}RESTRICTED_NOBODY`, title: `${UNAUTH_TITLE} invoice`, visibility: 'restricted', body: UNAUTH_BODY }),
    rec({ id: `${UNAUTH_ID}RESTRICTED_TRUE`, title: `${UNAUTH_TITLE} invoice`, restricted: true, ownerUserId: ALICE, body: UNAUTH_BODY }),
    rec({ id: `${UNAUTH_ID}PRIVATE_BOB`, title: `${UNAUTH_TITLE} invoice`, visibility: 'private', ownerUserId: BOB, body: UNAUTH_BODY }),
    rec({ id: `${UNAUTH_ID}ALLOWED_BOB`, title: `${UNAUTH_TITLE} invoice`, allowedUserIds: [BOB], body: UNAUTH_BODY }),
    rec({ id: `${UNAUTH_ID}DENIED_ALICE`, title: `${UNAUTH_TITLE} invoice`, deniedUserIds: [ALICE], body: UNAUTH_BODY }),
    rec({ id: `${UNAUTH_ID}DELETED`, title: `${UNAUTH_TITLE} invoice`, deleted: true, ownerUserId: ALICE, body: UNAUTH_BODY }),
    rec({ id: `${UNAUTH_ID}REVOKED`, title: `${UNAUTH_TITLE} invoice`, status: 'revoked', revokedAt: NOW, ownerUserId: ALICE, body: UNAUTH_BODY }),
    rec({ id: `${UNAUTH_ID}DELETED_AT`, title: `${UNAUTH_TITLE} invoice`, deletedAt: NOW, ownerUserId: ALICE, body: UNAUTH_BODY }),
    rec({ id: `${UNAUTH_ID}UNKNOWN_VIS`, title: `${UNAUTH_TITLE} invoice`, visibility: 'mystery', body: UNAUTH_BODY }),
    rec({ id: `${UNAUTH_ID}VISIBILITY_OBJECT`, title: `${UNAUTH_TITLE} invoice`, visibility: { level: 'workspace' }, body: UNAUTH_BODY }),
  ];

  const index = buildIndex(records);
  assert.deepEqual(index.entries.map((entry) => entry.id), ['alice-allow-1', 'alice-private-1', 'visible-1']);
  assert.equal(index.recordCount, 3);
  assert.equal(Object.values(index.counts).reduce((sum, count) => sum + count, 0), 3);
  const indexJson = JSON.stringify(index);
  assert.equal(indexJson.includes(UNAUTH_ID), false);
  assert.equal(indexJson.includes('ZQX_UNAUTH'), false);
  assert.equal(indexJson.includes('ws-other'), false);

  // Unauthorized malformed records are ignored before validation and cannot break or leak into the index.
  assert.doesNotThrow(() => buildIndex([rec({ id: 'still-ok', title: 'Still invoice' }), { workspaceId: 'ws-other', category: 'not-a-category' }]));

  const result = searchUniversalSearch(index, 'invoice');
  assert.equal(result.total, 3);
  assert.deepEqual(resultIds(result), ['alice-allow-1', 'alice-private-1', 'visible-1']);
  assert.equal(Object.values(result.categoryCounts).reduce((sum, count) => sum + count, 0), 3);
  assert.equal(result.groups[0].total, 3);
  const resultJson = JSON.stringify(result);
  assert.equal(resultJson.includes('ZQX_UNAUTH'), false);
  assert.equal(resultJson.includes(UNAUTH_ID), false);

  const sentinelQuery = searchUniversalSearch(index, 'ZQX_UNAUTH_TITLE_SENTINEL');
  assert.equal(sentinelQuery.total, 0);
  assert.deepEqual(sentinelQuery.results, []);
  assert.equal(JSON.stringify(sentinelQuery.suggestions).includes('ZQX_UNAUTH'), false);

  // The index principal is bound: a different user/workspace gets a denied, empty result.
  for (const options of [{ user: BOB }, { userId: BOB }, { workspaceId: 'ws-other' }]) {
    const denied = searchUniversalSearch(index, 'invoice', options);
    assert.equal(denied.denied, true);
    assert.equal(denied.total, 0);
    assert.deepEqual(denied.results, []);
    assert.deepEqual(denied.groups, []);
    assert.deepEqual(denied.suggestions, []);
    assert.deepEqual(denied.categoryCounts, zeroCounts());
    const deniedJson = JSON.stringify(denied);
    assert.equal(deniedJson.includes('visible invoice'), false);
    assert.equal(deniedJson.includes('alice-private-1'), false);
  }

  // The same records are visible to the other user only through their own index.
  const bobIndex = buildIndex(records, { user: BOB });
  assert.deepEqual(
    new Set(bobIndex.entries.map((entry) => entry.id)),
    new Set([
      'visible-1',
      `${UNAUTH_ID}ALLOWED_BOB`,
      `${UNAUTH_ID}DENIED_ALICE`,
      `${UNAUTH_ID}PRIVATE_BOB`,
      `${UNAUTH_ID}RESTRICTED_BOB`,
    ]),
  );
  assert.equal(bobIndex.recordCount, 5);

  // Optional workspace membership fact fails closed when the user is not a member.
  const notMember = buildIndex(records, { workspaceMembers: [BOB] });
  assert.equal(notMember.recordCount, 0);
  assert.deepEqual(notMember.entries, []);
  assert.deepEqual(notMember.counts, zeroCounts());
  assert.equal(JSON.stringify(notMember).includes('visible-1'), false);
  assert.equal(searchUniversalSearch(notMember, 'invoice').total, 0);
  assert.equal(buildIndex(records, { workspaceMembers: [ALICE, BOB] }).recordCount, 3);
  assert.equal(buildIndex(records, { user: BOB, workspaceMembers: [ALICE] }).recordCount, 0);

  // String user and {id} user resolve to the same principal and digest.
  assert.equal(buildIndex(records, { now: NOW }).digest, buildIndex(records, { now: NOW, user: { id: ALICE } }).digest);

  // Direct predicate contract.
  const principal = { workspaceId: WS, userId: ALICE };
  assert.equal(isRecordAuthorizedForUniversalSearch(records[4], principal), false);
  assert.equal(isRecordAuthorizedForUniversalSearch(records[4], { workspaceId: WS, userId: BOB }), true);
  assert.equal(isRecordAuthorizedForUniversalSearch(records[9], principal), false);
  assert.equal(isRecordAuthorizedForUniversalSearch(records[10], principal), false);
  assert.equal(isRecordAuthorizedForUniversalSearch(records[3], principal), false);
  assert.equal(isRecordAuthorizedForUniversalSearch(null, principal), false);
});

test('deleted, revoked, trashed and removed records are excluded even for their owner', () => {
  const records = [
    rec({ id: 'live', ownerUserId: ALICE, title: 'Live item' }),
    rec({ id: 'deleted-flag', ownerUserId: ALICE, title: 'Gone deleted', deleted: true }),
    rec({ id: 'deleted-at', ownerUserId: ALICE, title: 'Gone timestamp', deletedAt: NOW }),
    rec({ id: 'revoked-flag', ownerUserId: ALICE, title: 'Gone revoked', revoked: true }),
    rec({ id: 'revoked-status', ownerUserId: ALICE, title: 'Gone status', status: 'revoked' }),
    rec({ id: 'revoked-at', ownerUserId: ALICE, title: 'Gone revoked at', revokedAt: NOW }),
    rec({ id: 'trashed', ownerUserId: ALICE, title: 'Gone trashed', status: 'trashed' }),
    rec({ id: 'removed', ownerUserId: ALICE, title: 'Gone removed', status: 'removed' }),
  ];
  const index = buildIndex(records);
  assert.deepEqual(index.entries.map((entry) => entry.id), ['live']);
  assert.equal(index.recordCount, 1);
  const result = searchUniversalSearch(index, 'item');
  assert.deepEqual(resultIds(result), ['live']);
  assert.equal(result.total, 1);
  assert.equal(Object.values(result.categoryCounts).reduce((sum, count) => sum + count, 0), 1);
});

test('files index metadata only: file content/body is never tokenized, stored, searchable or counted', () => {
  const FILE_BODY = 'ZZZFILEBODYSENTINEL9f3c';
  const records = [
    rec({
      id: 'f1',
      category: 'files',
      title: 'Quarterly report.pdf',
      description: 'Board pack',
      path: '/finance/quarterly-report.pdf',
      mimeType: 'application/pdf',
      extension: 'pdf',
      tags: ['finance'],
      body: FILE_BODY,
      content: FILE_BODY,
      text: FILE_BODY,
    }),
    rec({ id: 'note', category: 'tasks', title: 'File follow-up', body: 'Unrelated note' }),
  ];
  const index = buildIndex(records);
  const fileEntry = index.entries.find((entry) => entry.id === 'f1');
  assert.ok(fileEntry);
  assert.deepEqual(Object.keys(fileEntry.fields), ['id', 'title', 'description', 'tags', 'path', 'mimeType', 'extension']);
  assert.equal(Object.hasOwn(fileEntry.fields, 'body'), false);
  assert.equal(JSON.stringify(index).includes(FILE_BODY), false);
  assert.equal(searchUniversalSearch(index, FILE_BODY).total, 0);
  assert.equal(searchUniversalSearch(index, 'quarterly').total, 1);
  assert.equal(searchUniversalSearch(index, 'pdf').total, 1);
  const fileResult = searchUniversalSearch(index, 'finance');
  assert.equal(fileResult.total, 1);
  assert.equal(fileResult.results[0].id, 'f1');
  assert.equal(Object.hasOwn(fileResult.results[0], 'body'), false);
  assert.equal(Object.hasOwn(fileResult.results[0], 'content'), false);
});

// ---------------------------------------------------------------------------
// Secret redaction
// ---------------------------------------------------------------------------

test('secret-like text is redacted before indexing and never appears in snippet, highlights, reasons, query echo or digest', () => {
  const password = ['Hunter2', 'Vault', 'Secret'].join('');
  const providerKey = ['sk', 'proj', `${'A'.repeat(24)}9876`].join('-');
  const githubToken = ['ghp', 'Q'.repeat(36)].join('_');
  const privateKey = `${['-----BEGIN', 'PRIVATE KEY-----'].join(' ')}\nMIIE${'B'.repeat(30)}\n${['-----END', 'PRIVATE KEY-----'].join(' ')}`;
  const secrets = [password, providerKey, githubToken, `MIIE${'B'.repeat(30)}`];
  const body = `Rotation steps. password=${password} token=${providerKey} github ${githubToken} key ${privateKey} tail after secret end.`;
  const index = buildIndex([rec({ id: 's1', title: 'Deploy rotation guide', body })]);
  const indexJson = JSON.stringify(index);
  for (const secret of secrets) assert.equal(indexJson.includes(secret), false, `index leaked ${secret.slice(0, 6)}…`);
  assert.ok(indexJson.includes('[redacted]'));

  const result = searchUniversalSearch(index, 'rotation');
  assert.equal(result.total, 1);
  const item = result.results[0];
  assert.equal(item.snippet.field, 'body');
  assert.ok(item.snippet.text.includes('Rotation'));
  assert.ok(item.snippet.text.includes('[redacted]'));
  assert.ok(item.snippet.text.includes('tail after secret end'));
  const resultJson = JSON.stringify(result);
  for (const secret of secrets) assert.equal(resultJson.includes(secret), false);
  assert.equal(item.snippet.text.slice(item.snippet.highlights[0].start, item.snippet.highlights[0].end), 'Rotation');

  const secretQuery = searchUniversalSearch(index, `password=${password}`);
  const secretQueryJson = JSON.stringify(secretQuery);
  assert.equal(secretQueryJson.includes(password), false);
  assert.ok(secretQuery.query.includes('[redacted]'));
  assert.equal(secretQueryJson.includes(providerKey), false);

  assert.equal(redactSecrets(`Authorization: Bearer ${'x'.repeat(30)}`).includes('x'.repeat(30)), false);
  assert.equal(redactSecrets(`api_key=${'Z'.repeat(20)}`).includes('Z'.repeat(20)), false);
});

// ---------------------------------------------------------------------------
// Recent ordering and injected clock
// ---------------------------------------------------------------------------

test('recent sort and the updatedWithinDays filter use the injected clock and never a wall clock', () => {
  const records = [
    rec({ id: 'old', title: 'report archive', updatedAt: iso(NOW_MS - 20 * DAY_MS) }),
    rec({ id: 'mid', title: 'weekly report summary', updatedAt: iso(NOW_MS - 5 * DAY_MS) }),
    rec({ id: 'new', title: 'notes', description: 'report', updatedAt: iso(NOW_MS - 2 * DAY_MS) }),
  ];
  const index = buildIndex(records, { now: NOW });
  assert.equal(index.builtAt, NOW);
  assert.equal(searchUniversalSearch(index, 'report').generatedAt, NOW);

  const relevance = searchUniversalSearch(index, 'report');
  assert.deepEqual(resultIds(relevance), ['old', 'new', 'mid']);
  const recent = searchUniversalSearch(index, 'report', { sort: 'recent' });
  assert.deepEqual(resultIds(recent), ['new', 'mid', 'old']);

  const within = searchUniversalSearch(index, 'report', { sort: 'recent', updatedWithinDays: 7, now: NOW });
  assert.deepEqual(resultIds(within), ['new', 'mid']);
  assert.equal(within.total, 2);
  assert.equal(within.filters.updatedWithinDays, 7);

  const viaClock = searchUniversalSearch(index, 'report', { sort: 'recent', recentDays: 7, clock: () => NOW_MS });
  assert.deepEqual(resultIds(viaClock), ['new', 'mid']);
  assert.equal(viaClock.filters.updatedWithinDays, 7);

  // With no explicit search clock, the injected index build time is the fixed reference.
  const inherited = searchUniversalSearch(index, 'report', { updatedWithinDays: 7 });
  assert.deepEqual(new Set(resultIds(inherited)), new Set(['new', 'mid']));
  assert.equal(inherited.generatedAt, NOW);

  // No implicit wall clock: an index built without a clock cannot use a recency filter.
  const noClockIndex = buildIndex(records);
  assert.equal(noClockIndex.builtAt, null);
  assert.equal(searchUniversalSearch(noClockIndex, 'report').generatedAt, null);
  assertErrorCode(
    () => searchUniversalSearch(noClockIndex, 'report', { updatedWithinDays: 7 }),
    'universalSearch/missing-clock',
  );
  assertErrorCode(
    () => searchUniversalSearch(index, 'report', { now: NOW, clock: () => NOW_MS }),
    'universalSearch/invalid-clock',
  );

  let calls = 0;
  const counted = buildIndex(records, { clock: () => { calls += 1; return NOW_MS; } });
  assert.equal(calls, 1);
  assert.equal(counted.builtAt, NOW);
});

// ---------------------------------------------------------------------------
// Determinism, stable tie-break, digest, immutability, one-shot API
// ---------------------------------------------------------------------------

test('stable tie-break, input-order independence, frozen outputs and a stable sha256 digest', () => {
  const records = [
    rec({ id: 'b', category: 'tasks', title: 'Shared alpha' }),
    rec({ id: 'a', category: 'tasks', title: 'Shared alpha' }),
    rec({ id: 'a', category: 'files', title: 'Shared alpha' }),
    rec({ id: 'z', category: 'chats', title: 'Shared alpha' }),
  ];
  const before = JSON.stringify(records);
  const index = buildIndex(records, { now: NOW });
  assert.match(index.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(index.schema, UNIVERSAL_SEARCH_INDEX_SCHEMA);
  assert.equal(JSON.stringify(records), before, 'inputs must not be mutated');

  const result = searchUniversalSearch(index, 'shared alpha', { now: NOW });
  assert.deepEqual(
    result.results.map((item) => [item.category, item.id]),
    [['chats', 'z'], ['tasks', 'a'], ['tasks', 'b'], ['files', 'a']],
  );
  assert.match(result.digest, /^sha256:[0-9a-f]{64}$/);
  assert.ok(Object.isFrozen(index));
  assert.ok(Object.isFrozen(index.entries));
  assert.ok(Object.isFrozen(index.entries[0]));
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.results[0]));
  assert.ok(Object.isFrozen(result.results[0].snippet));
  assert.throws(() => { result.total = 99; }, TypeError);

  const reversedIndex = buildIndex([...records].reverse(), { now: NOW });
  assert.equal(reversedIndex.digest, index.digest);
  const reversedResult = searchUniversalSearch(reversedIndex, 'shared alpha', { now: NOW });
  assert.equal(reversedResult.digest, result.digest);
  assert.deepEqual(resultIds(reversedResult), resultIds(result));

  assert.notEqual(
    searchUniversalSearch(index, 'shared', { now: NOW }).digest,
    searchUniversalSearch(index, 'alpha', { now: NOW }).digest,
  );
  assert.equal(result.digest, searchUniversalSearch(index, 'shared alpha', { now: NOW }).digest);
});

test('one-shot universalSearch is equivalent to build+search and resolves its optional clock exactly once', () => {
  const records = [
    rec({ id: 'p1', title: 'Invoice', description: 'Core finance' }),
    rec({ id: 'c1', category: 'chats', title: 'Invoice thread', body: 'discussion' }),
  ];
  const index = buildIndex(records, { now: NOW });
  const built = searchUniversalSearch(index, 'invoice', { now: NOW });
  const oneShot = universalSearch({ records, workspaceId: WS, user: ALICE, query: 'invoice', now: NOW });
  assert.deepEqual(oneShot.results.map((item) => item.id), built.results.map((item) => item.id));
  assert.equal(oneShot.digest, built.digest);

  let calls = 0;
  const clocked = universalSearch({
    records,
    workspaceId: WS,
    userId: ALICE,
    query: 'invoice',
    clock: () => { calls += 1; return NOW_MS; },
  });
  assert.equal(calls, 1);
  assert.equal(clocked.generatedAt, NOW);
  assert.equal(clocked.total, 2);

  const filtered = universalSearch({
    records,
    workspaceId: WS,
    user: ALICE,
    query: 'invoice',
    categories: ['chats'],
    limit: 1,
    now: NOW,
  });
  assert.deepEqual(resultIds(filtered), ['c1']);
  assert.equal(filtered.total, 1);
});

test('invalid inputs and option values fail with explicit universalSearch error codes', () => {
  assertErrorCode(() => buildUniversalSearchIndex({ records: [], user: ALICE }), 'universalSearch/invalid-workspace');
  assertErrorCode(() => buildUniversalSearchIndex({ records: [], workspaceId: WS }), 'universalSearch/invalid-user');
  assertErrorCode(() => buildUniversalSearchIndex({ records: 'nope', workspaceId: WS, user: ALICE }), 'universalSearch/invalid-options');
  assertErrorCode(() => buildUniversalSearchIndex({ records: [], workspaceId: WS, user: ALICE, nope: true }), 'universalSearch/invalid-options');
  assertErrorCode(() => buildUniversalSearchIndex({ records: [], workspaceId: WS, user: ALICE, userId: BOB }), 'universalSearch/invalid-user');
  assertErrorCode(
    () => buildUniversalSearchIndex({ records: [rec({ id: 'dup' }), rec({ id: 'dup' })], workspaceId: WS, user: ALICE }),
    'universalSearch/duplicate-record',
  );
  assertErrorCode(() => buildIndex([rec({ id: '' })]), 'universalSearch/invalid-record');
  assertErrorCode(() => buildIndex([rec({ id: 'bad-cat', category: 'unknown' })]), 'universalSearch/invalid-record');

  const index = buildIndex([rec({ id: 'one', title: 'Alpha' })]);
  assertErrorCode(() => searchUniversalSearch({}, 'alpha'), 'universalSearch/invalid-index');
  assertErrorCode(() => searchUniversalSearch(index, 42), 'universalSearch/invalid-query');
  assertErrorCode(() => searchUniversalSearch(index, 'alpha', { limit: 0 }), 'universalSearch/invalid-limit');
  assertErrorCode(() => searchUniversalSearch(index, 'alpha', { limit: UNIVERSAL_SEARCH_DEFAULTS.maxLimit + 1 }), 'universalSearch/invalid-limit');
  assertErrorCode(() => searchUniversalSearch(index, 'alpha', { offset: -1 }), 'universalSearch/invalid-offset');
  assertErrorCode(() => searchUniversalSearch(index, 'alpha', { sort: 'random' }), 'universalSearch/invalid-sort');
  assertErrorCode(() => searchUniversalSearch(index, 'alpha', { categories: ['nope'] }), 'universalSearch/invalid-category');
  assertErrorCode(() => searchUniversalSearch(index, 'alpha', { tags: 42 }), 'universalSearch/invalid-filter');
  assertErrorCode(() => searchUniversalSearch(index, 'alpha', { updatedWithinDays: 0 }), 'universalSearch/invalid-filter');
  assertErrorCode(() => searchUniversalSearch(index, 'alpha', { bogus: true }), 'universalSearch/invalid-options');
  assertErrorCode(() => searchUniversalSearch(index, 'alpha', { filters: { bogus: true } }), 'universalSearch/invalid-options');
  assertErrorCode(
    () => searchUniversalSearch(index, 'alpha', { filters: { categories: ['projects'] }, categories: ['projects'] }),
    'universalSearch/invalid-filter',
  );
  assertErrorCode(
    () => searchUniversalSearch(index, 'alpha', { now: NOW, clock: () => NOW_MS }),
    'universalSearch/invalid-clock',
  );
});

test('module source stays pure: no wall clock, randomness, filesystem, network, environment or timers', () => {
  const modulePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/universalSearch.js');
  const source = readFileSync(modulePath, 'utf8');
  const forbidden = [
    /\bDate\.now\b/,
    /new\s+Date\(\s*\)/,
    /\bMath\.random\b/,
    /['"]node:fs['"]|['"]node:http['"]|['"]node:https['"]|['"]node:net['"]/,
    /\bprocess\.env\b/,
    /\bsetTimeout\b|\bsetInterval\b/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\brequire\s*\(/,
  ];
  for (const pattern of forbidden) {
    assert.equal(source.match(pattern), null, `unexpected side-effect token: ${pattern}`);
  }
  assert.match(source, /import \{ createHash \} from 'node:crypto';/);
  assert.equal((source.match(/from 'node:/g) ?? []).length, 1);

  // Public constants stay coherent.
  assert.equal(UNIVERSAL_SEARCH_CATEGORIES.length, 8);
  assert.equal(UNIVERSAL_SEARCH_SORTS.join(','), 'relevance,recent');
  assert.ok(UNIVERSAL_SEARCH_MATCH_KINDS.includes('phrase'));
  assert.ok(UNIVERSAL_SEARCH_FIELD_WEIGHTS.title > UNIVERSAL_SEARCH_FIELD_WEIGHTS.body);
  assert.deepEqual(UNIVERSAL_SEARCH_CATEGORY_LABELS.files, { en: 'Files', ar: 'الملفات' });
});
