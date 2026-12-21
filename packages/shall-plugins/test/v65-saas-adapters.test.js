import { test } from 'node:test';
import assert from 'node:assert/strict';
import { invokeAdapter, validateAdapterContract } from '../src/adapter-contract.js';
import { createAwsAdapter, signAwsV4, createSaasAdapters, validateProviderBaseUrl } from '../src/saas-adapters.js';
import { SAAS_SPECS } from '../src/saas-providers.js';
import { CATALOG_ENTRIES } from '../src/catalog.js';
import { createCatalogAdapters } from '../src/adapters.js';

const LOCAL_IDS = new Set(['git', 'playwright', 'sqlite', 'docker', 'kubernetes', 'blender', 'ollama']);
const saasAdapters = [...createSaasAdapters(SAAS_SPECS), createAwsAdapter()];
const byId = new Map(saasAdapters.map((a) => [a.id, a]));
const SaaS_CATALOG = CATALOG_ENTRIES.filter((e) => !LOCAL_IDS.has(e.id));

// Secret-looking credential values that must never appear in a result envelope.
const SECRET_FIELD = /token|key|pat|password|secret/i;

const CREDS = {
  aws: { accessKeyId: 'AKIAFIXTUREEXAMPLE', secretAccessKey: 'fixture-aws-secret-access-key-123', sessionToken: 'fixture-aws-session-token-123', region: 'us-east-1' },
  'google-cloud': { accessToken: 'fixture-google-token-123' },
  'microsoft-azure': { accessToken: 'fixture-arm-token-123' },
  'huawei-cloud': { token: 'fixture-huawei-token-123', projectId: 'proj-123' },
  cloudflare: { apiToken: 'fixture-cf-token-123' },
  digitalocean: { token: 'fixture-do-token-123' },
  github: { token: 'fixture-github-token-123' },
  gitlab: { token: 'fixture-gitlab-token-123' },
  bitbucket: { accessToken: 'fixture-bitbucket-token-123' },
  'azure-devops': { pat: 'fixture-azdo-pat-123' },
  circleci: { token: 'fixture-circle-token-123' },
  vercel: { token: 'fixture-vercel-token-123' },
  netlify: { token: 'fixture-netlify-token-123' },
  'hcp-terraform': { token: 'fixture-terraform-token-123' },
  jira: { siteUrl: 'https://example.atlassian.net', accessToken: 'fixture-jira-token-123' },
  linear: { apiKey: 'fixture-linear-key-123' },
  asana: { accessToken: 'fixture-asana-token-123' },
  trello: { apiKey: 'fixture-trello-key-123', token: 'fixture-trello-token-123' },
  figma: { pat: 'fixture-figma-token-123' },
  slack: { token: 'fixture-slack-token-123' },
  'microsoft-teams': { accessToken: 'fixture-teams-token-123' },
  discord: { botToken: 'fixture-discord-token-123' },
  gmail: { accessToken: 'fixture-gmail-token-123' },
  'google-calendar': { accessToken: 'fixture-gcal-token-123' },
  'google-drive': { accessToken: 'fixture-gdrive-token-123' },
  onedrive: { accessToken: 'fixture-onedrive-token-123' },
  dropbox: { accessToken: 'fixture-dropbox-token-123' },
  notion: { accessToken: 'fixture-notion-token-123' },
  confluence: { siteUrl: 'https://example.atlassian.net', accessToken: 'fixture-confluence-token-123' },
  sentry: { token: 'fixture-sentry-token-123' },
  grafana: { baseUrl: 'https://grafana.example.com', token: 'fixture-grafana-token-123' },
  datadog: { apiKey: 'fixture-datadog-api-key-123', applicationKey: 'fixture-datadog-app-key-123', baseUrl: 'https://api.datadoghq.com' },
  dynatrace: { baseUrl: 'https://env123.live.dynatrace.com', apiToken: 'fixture-dynatrace-token-123' },
};

function assertNoSecretLeak(result, creds, label) {
  const text = JSON.stringify(result);
  for (const [k, v] of Object.entries(creds)) {
    if (SECRET_FIELD.test(k) && typeof v === 'string' && v.length >= 6) {
      assert.equal(text.includes(v), false, `${label}: result leaked ${k}`);
    }
  }
  assert.equal(text.includes('Bearer '), false, `${label}: result must not include auth header text`);
}

/** Run one action with a scripted fetch and record calls. */
async function runWithFetch(adapter, actionId, params, { creds, responses, ctx = {} }) {
  const calls = [];
  const queue = [...responses];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body, redirect: init.redirect });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected fetch call #${calls.length} for ${adapter.id}`);
    const status = next.status ?? 200;
    const body = next.body;
    const isText = typeof body === 'string';
    return new Response(isText ? body : JSON.stringify(body), { status, headers: { 'content-type': isText ? 'text/xml' : 'application/json', ...(next.headers ?? {}) } });
  };
  const result = await invokeAdapter(adapter, actionId, params, { credentials: { [adapter.id]: creds }, fetchImpl, ...ctx });
  return { result, calls, remaining: queue.length };
}

const PRIMARY = {
  'google-cloud': {
    params: { project: 'demo-project', location: 'us-central1' }, urlIncludes: 'run.googleapis.com/v2/projects/demo-project/locations/us-central1/services',
    responses: [{ body: { services: [{ name: 'projects/demo-project/locations/us-central1/services/svc-one', uri: 'https://svc-one.example.run.app', latestReadyRevision: 'projects/demo-project/locations/us-central1/services/svc-one/revisions/svc-one-00001', terminalCondition: { state: 'CONDITION_SUCCEEDED' }, updateTime: '2026-12-01T00:00:00Z' }], nextPageToken: null } }],
    check: (r) => { assert.equal(r.data.services[0].name, 'svc-one'); assert.equal(r.data.services[0].state, 'CONDITION_SUCCEEDED'); assert.equal(r.data.project, 'demo-project'); },
  },
  'microsoft-azure': {
    params: { subscriptionId: '00000000-0000-0000-0000-000000000001' }, urlIncludes: 'management.azure.com/subscriptions/00000000-0000-0000-0000-000000000001/resourcegroups?api-version=2021-04-01',
    responses: [{ body: { value: [{ id: '/subscriptions/x/resourceGroups/rg-one', name: 'rg-one', location: 'eastus', properties: { provisioningState: 'Succeeded' } }] } }],
    check: (r) => { assert.equal(r.data.resourceGroups[0].name, 'rg-one'); assert.equal(r.data.resourceGroups[0].provisioningState, 'Succeeded'); },
  },
  'huawei-cloud': {
    params: { region: 'eu-west-101' }, urlIncludes: 'ecs.eu-west-101.myhuaweicloud.com/v2.1/proj-123/servers/detail?limit=50',
    responses: [{ body: { servers: [{ id: 's1', name: 'ecs-one', status: 'ACTIVE', flavor: { id: 's6.large.2' }, created: '2026-11-01T00:00:00Z', updated: '2026-12-01T00:00:00Z', addresses: {} }] } }],
    check: (r) => { assert.equal(r.data.servers[0].name, 'ecs-one'); assert.equal(r.data.servers[0].status, 'ACTIVE'); },
  },
  cloudflare: {
    params: {}, urlIncludes: 'api.cloudflare.com/client/v4/zones?per_page=50&page=1',
    responses: [{ body: { success: true, result: [{ id: 'zone-id-1', name: 'example.com', status: 'active', paused: false, type: 'full', plan: { name: 'Free' }, account: { name: 'Acme' } }], result_info: { page: 1, total_pages: 1 } } }],
    check: (r) => { assert.equal(r.data.zones[0].name, 'example.com'); assert.equal(r.data.zones[0].status, 'active'); assert.equal(r.data.zones[0].plan, 'Free'); },
  },
  digitalocean: {
    params: {}, urlIncludes: 'api.digitalocean.com/v2/droplets?per_page=50&page=1',
    responses: [{ body: { droplets: [{ id: 1, name: 'web-1', status: 'active', region: { slug: 'nyc3' }, size_slug: 's-1vcpu-1gb', vcpus: 1, memory: 1024, disk: 25, created_at: '2026-12-01T00:00:00Z', networks: { v4: [{ type: 'public', ip_address: '203.0.113.5' }] } }], meta: { total: 1 } } }],
    check: (r) => { assert.equal(r.data.droplets[0].name, 'web-1'); assert.equal(r.data.droplets[0].region, 'nyc3'); assert.equal(r.data.droplets[0].publicIpv4, '203.0.113.5'); assert.equal(r.data.total, 1); },
  },
  github: {
    params: {}, urlIncludes: 'api.github.com/user/repos?per_page=50&sort=updated&affiliation=owner%2Ccollaborator%2Corganization_member',
    responses: [{ body: [{ full_name: 'octo/hello', private: false, default_branch: 'main', archived: false, updated_at: '2026-12-01T00:00:00Z', html_url: 'https://github.com/octo/hello', permissions: { pull: true, push: false } }] }],
    check: (r) => { assert.equal(r.data.repositories[0].fullName, 'octo/hello'); assert.equal(r.data.repositories[0].defaultBranch, 'main'); assert.equal(r.data.count, 1); },
  },
  gitlab: {
    params: {}, urlIncludes: 'gitlab.com/api/v4/projects?membership=true&simple=true&per_page=50&order_by=last_activity_at',
    responses: [{ body: [{ id: 1, path_with_namespace: 'group/project', web_url: 'https://gitlab.com/group/project', default_branch: 'main', visibility: 'private', last_activity_at: '2026-12-01T00:00:00Z' }] }],
    check: (r) => { assert.equal(r.data.projects[0].pathWithNamespace, 'group/project'); assert.equal(r.data.projects[0].visibility, 'private'); },
  },
  bitbucket: {
    params: {}, urlIncludes: 'api.bitbucket.org/2.0/repositories?pagelen=50&sort=-updated_on',
    responses: [{ body: { values: [{ full_name: 'ws/repo', slug: 'repo', uuid: '{uuid-1}', is_private: true, mainbranch: { name: 'main' }, updated_on: '2026-12-01T00:00:00Z', links: { html: { href: 'https://bitbucket.org/ws/repo' } } }] } }],
    check: (r) => { assert.equal(r.data.repositories[0].fullName, 'ws/repo'); assert.equal(r.data.repositories[0].defaultBranch, 'main'); },
  },
  'azure-devops': {
    action: 'projects.list', params: { organization: 'acme-org' }, urlIncludes: 'dev.azure.com/acme-org/_apis/projects?api-version=7.1&%24top=50',
    responses: [{ body: { value: [{ id: 'p1', name: 'Project One', state: 'wellFormed', visibility: 'private' }] } }],
    check: (r) => { assert.equal(r.data.projects[0].name, 'Project One'); assert.equal(r.data.projects[0].visibility, 'private'); },
  },
  circleci: {
    params: { projectSlug: 'gh/acme-org/web-app' }, urlIncludes: 'circleci.com/api/v2/project/gh/acme-org/web-app/pipeline',
    responses: [{ body: { items: [{ id: '00000000-0000-0000-0000-000000000001', number: 5, state: 'success', created_at: '2026-12-01T00:00:00Z', vcs: { branch: 'main', revision: 'abc123' }, trigger: { actor: { login: 'octo' } } }], next_page_token: null } }],
    check: (r) => { assert.equal(r.data.pipelines[0].number, 5); assert.equal(r.data.pipelines[0].branch, 'main'); assert.equal(r.data.latest.state, 'success'); },
  },
  vercel: {
    params: { projectId: 'prj_demo123' }, urlIncludes: 'api.vercel.com/v6/deployments?projectId=prj_demo123&limit=5',
    responses: [{ body: { deployments: [{ uid: 'dpl_1', name: 'web-app', url: 'web-app.vercel.app', state: 'READY', readyState: 'READY', target: 'production', created: 1764547200000, meta: { githubCommitSha: 'abc123', githubCommitMessage: 'Ship it' } }] } }],
    check: (r) => { assert.equal(r.data.latest.uid, 'dpl_1'); assert.equal(r.data.latest.target, 'production'); assert.equal(r.data.latest.commitSha, 'abc123'); },
  },
  netlify: {
    params: {}, urlIncludes: 'api.netlify.com/api/v1/sites?per_page=50&page=1',
    responses: [{ body: [{ id: 'site-12345', name: 'mysite', url: 'https://mysite.netlify.app', ssl_url: 'https://mysite.netlify.app', state: 'current', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', published_deploy: { id: 'dep-1', state: 'ready', published_at: '2026-12-01T00:00:00Z' } }] }],
    check: (r) => { assert.equal(r.data.sites[0].name, 'mysite'); assert.equal(r.data.sites[0].publishedDeploy.state, 'ready'); },
  },
  'hcp-terraform': {
    params: { organization: 'acme-org', workspace: 'prod' }, urlIncludes: 'app.terraform.io/api/v2/organizations/acme-org/workspaces/prod/runs?page%5Bsize%5D=1',
    responses: [{ body: { data: [{ id: 'run-1', attributes: { status: 'applied', message: 'Applied successfully', 'created-at': '2026-12-01T00:00:00Z', 'has-changes': true, 'is-destroy': false, source: 'tfe-api' } }] } }],
    check: (r) => { assert.equal(r.data.latest.id, 'run-1'); assert.equal(r.data.latest.status, 'applied'); assert.equal(r.data.workspaceName, 'prod'); },
  },
  jira: {
    params: {}, urlIncludes: 'example.atlassian.net/rest/api/3/search/jql?jql=',
    responses: [{ body: { issues: [{ key: 'ENG-1', fields: { summary: 'Fix login', status: { name: 'In Progress' }, assignee: { displayName: 'Octo' }, priority: { name: 'High' }, updated: '2026-12-01T00:00:00Z' } }], isLast: true } }],
    check: (r) => { assert.equal(r.data.issues[0].key, 'ENG-1'); assert.equal(r.data.issues[0].status, 'In Progress'); assert.equal(r.data.issues[0].assignee, 'Octo'); },
  },
  linear: {
    params: { teamKey: 'ENG' }, urlIncludes: 'api.linear.app/graphql',
    responses: [{ body: { data: { viewer: { assignedIssues: { nodes: [{ identifier: 'ENG-1', title: 'Fix login', url: 'https://linear.app/acme/issue/ENG-1', priority: 2, updatedAt: '2026-12-01T00:00:00Z', state: { name: 'In Progress', type: 'started' }, team: { key: 'ENG', name: 'Engineering' } }], pageInfo: { hasNextPage: false, endCursor: null } } } } } }],
    check: (r) => { assert.equal(r.data.issues[0].identifier, 'ENG-1'); assert.equal(r.data.issues[0].state, 'In Progress'); assert.equal(r.data.count, 1); },
  },
  asana: {
    params: { projectGid: '1200000000000001' }, urlIncludes: 'app.asana.com/api/1.0/projects/1200000000000001/tasks?limit=50',
    responses: [{ body: { data: [{ gid: '1200000000000002', name: 'Task one', completed: false, due_on: '2026-12-31', assignee: { name: 'Octo' } }], next_page: null } }],
    check: (r) => { assert.equal(r.data.tasks[0].name, 'Task one'); assert.equal(r.data.tasks[0].assignee, 'Octo'); assert.equal(r.data.tasks[0].completed, false); },
  },
  trello: {
    params: { boardId: '5ab5e6a1b2c3d4e5f6a7b8c9' }, urlIncludes: 'api.trello.com/1/boards/5ab5e6a1b2c3d4e5f6a7b8c9/lists?',
    responses: [
      { body: [{ id: 'list-2', name: 'Done', pos: 32768, closed: false }, { id: 'list-1', name: 'Todo', pos: 16384, closed: false }] },
      { body: [{ id: 'card-1', name: 'Card one', idList: 'list-1', closed: false, url: 'https://trello.com/c/card-1', dateLastActivity: '2026-12-01T00:00:00Z' }] },
    ],
    check: (r) => { assert.deepEqual(r.data.lists.map((l) => l.name), ['Todo', 'Done']); assert.equal(r.data.cards[0].listId, 'list-1'); assert.equal(r.data.cards[0].url, 'https://trello.com/c/card-1'); },
  },
  figma: {
    params: { fileKey: 'AbCdEf123456' }, urlIncludes: 'api.figma.com/v1/files/AbCdEf123456?depth=1',
    responses: [{ body: { name: 'Design Token Kit', editorType: 'figma', version: '1234567890', lastModified: '2026-12-01T00:00:00Z', thumbnailUrl: 'https://figma.com/thumb.png', role: 'owner' } }],
    check: (r) => { assert.equal(r.data.name, 'Design Token Kit'); assert.equal(r.data.version, '1234567890'); },
  },
  slack: {
    params: { channel: 'C0123456789' }, urlIncludes: 'slack.com/api/conversations.history?channel=C0123456789&limit=20',
    responses: [{ body: { ok: true, messages: [{ ts: '1764547200.000100', user: 'U0123456789', text: 'hello from the channel', type: 'message' }], has_more: false, response_metadata: { next_cursor: '' } } }],
    check: (r) => { assert.equal(r.data.channel, 'C0123456789'); assert.equal(r.data.messages[0].text, 'hello from the channel'); assert.equal(r.data.untrustedContent, true); },
  },
  'microsoft-teams': {
    params: {}, urlIncludes: 'graph.microsoft.com/v1.0/me/joinedTeams',
    responses: [{ body: { value: [{ id: '00000000-0000-0000-0000-000000000001', displayName: 'Team One', description: 'desc' }] } }],
    check: (r) => { assert.equal(r.data.teams[0].displayName, 'Team One'); assert.equal(r.data.count, 1); },
  },
  discord: {
    params: {}, urlIncludes: 'discord.com/api/v10/users/@me/guilds',
    responses: [{ body: [{ id: '123456789012345678', name: 'Guild One', owner: false, permissions: '0', features: ['COMMUNITY'] }] }],
    check: (r) => { assert.equal(r.data.guilds[0].name, 'Guild One'); assert.equal(r.data.guilds[0].features[0], 'COMMUNITY'); },
  },
  gmail: {
    params: { query: 'from:boss@example.com newer_than:7d', limit: 2 }, urlIncludes: 'gmail.googleapis.com/gmail/v1/users/me/messages?q=from%3Aboss%40example.com+newer_than%3A7d&maxResults=2',
    responses: [
      { body: { messages: [{ id: 'm1', threadId: 't1' }, { id: 'm2', threadId: 't1' }], resultSizeEstimate: 2 } },
      { body: { id: 'm1', threadId: 't1', labelIds: ['INBOX'], snippet: 'Hello there', payload: { headers: [{ name: 'From', value: 'boss@example.com' }, { name: 'To', value: 'me@example.com' }, { name: 'Subject', value: 'Status update' }, { name: 'Date', value: 'Mon, 21 Dec 2026 10:00:00 +0400' }] } } },
      { body: { id: 'm2', threadId: 't1', labelIds: ['INBOX'], snippet: 'Second', payload: { headers: [{ name: 'From', value: 'boss@example.com' }, { name: 'Subject', value: 'Follow up' }] } } },
    ],
    check: (r) => { assert.equal(r.data.count, 2); assert.equal(r.data.messages[0].subject, 'Status update'); assert.equal(r.data.messages[1].subject, 'Follow up'); assert.equal(r.data.metadataOnly, true); assert.equal(JSON.stringify(r.data).includes('body'), false); },
  },
  'google-calendar': {
    params: { calendarId: 'primary', timeMin: '2026-12-21T00:00:00Z', limit: 5 }, urlIncludes: 'www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=2026-12-21T00%3A00%3A00Z',
    responses: [{ body: { items: [{ id: 'evt1', summary: 'Design sync', status: 'confirmed', start: { dateTime: '2026-12-22T09:00:00Z' }, end: { dateTime: '2026-12-22T09:30:00Z' }, location: 'Room 1', htmlLink: 'https://calendar.google.com/event?eid=evt1', organizer: { email: 'octo@example.com' } }], nextPageToken: null } }],
    check: (r) => { assert.equal(r.data.events[0].summary, 'Design sync'); assert.equal(r.data.events[0].start, '2026-12-22T09:00:00Z'); },
  },
  'google-drive': {
    params: { query: "name contains 'report' and trashed = false" }, urlIncludes: 'www.googleapis.com/drive/v3/files?q=name+contains+%27report%27+and+trashed+%3D+false',
    responses: [{ body: { files: [{ id: 'file-1', name: 'Q4-report.pdf', mimeType: 'application/pdf', modifiedTime: '2026-12-01T00:00:00Z', size: '12345', webViewLink: 'https://drive.google.com/file/d/file-1', owners: [{ displayName: 'Octo' }] }], nextPageToken: null } }],
    check: (r) => { assert.equal(r.data.files[0].name, 'Q4-report.pdf'); assert.equal(r.data.files[0].owner, 'Octo'); },
  },
  onedrive: {
    params: {}, urlIncludes: 'graph.microsoft.com/v1.0/me/drive/root/children?%24top=50',
    responses: [{ body: { value: [{ id: 'item-1', name: 'Docs', size: 0, folder: {}, lastModifiedDateTime: '2026-12-01T00:00:00Z', webUrl: 'https://onedrive.live.com/item-1' }] } }],
    check: (r) => { assert.equal(r.data.items[0].name, 'Docs'); assert.equal(r.data.items[0].isFolder, true); },
  },
  dropbox: {
    params: {}, urlIncludes: 'api.dropboxapi.com/2/files/list_folder',
    responses: [{ body: { entries: [{ '.tag': 'folder', name: 'Docs', path_display: '/Docs', id: 'id:1' }, { '.tag': 'file', name: 'notes.txt', path_display: '/notes.txt', id: 'id:2' }], has_more: false, cursor: 'cursor-1' } }],
    check: (r) => { assert.equal(r.data.entries[1].name, 'notes.txt'); assert.equal(r.data.entries[0].tag, 'folder'); assert.equal(r.data.hasMore, false); },
  },
  notion: {
    params: { query: 'shared' }, urlIncludes: 'api.notion.com/v1/search',
    responses: [{ body: { results: [{ object: 'page', id: '00000000-0000-0000-0000-000000000001', url: 'https://www.notion.so/shared-page', last_edited_time: '2026-12-01T00:00:00Z', created_time: '2026-11-01T00:00:00Z', parent: { type: 'workspace' }, properties: { Name: { type: 'title', title: [{ plain_text: 'Shared page' }] } } }], has_more: false, next_cursor: null } }],
    check: (r) => { assert.equal(r.data.results[0].title, 'Shared page'); assert.equal(r.data.results[0].object, 'page'); },
  },
  confluence: {
    params: { cql: 'type = page ORDER BY lastmodified DESC' }, urlIncludes: 'example.atlassian.net/wiki/rest/api/content/search?cql=',
    responses: [{ body: { results: [{ id: '12345', title: 'Runbook', type: 'page', status: 'current', space: { name: 'ENG', key: 'ENG' }, version: { number: 3 }, _links: { webui: '/spaces/ENG/pages/12345/Runbook' } }], size: 1, _links: {} } }],
    check: (r) => { assert.ok(r.data.pages[0].webUrl.endsWith('/wiki/spaces/ENG/pages/12345/Runbook')); assert.equal(r.data.pages[0].space, 'ENG'); },
  },
  sentry: {
    params: { organization: 'acme', project: 'web' }, urlIncludes: 'sentry.io/api/0/projects/acme/web/issues/?query=is%3Aunresolved',
    responses: [{ body: [{ id: 'issue-1', shortId: 'WEB-1', title: 'TypeError: undefined is not a function', culprit: 'app.js', status: 'unresolved', level: 'error', count: '12', userCount: 3, firstSeen: '2026-12-01T00:00:00Z', lastSeen: '2026-12-02T00:00:00Z', permalink: 'https://sentry.io/organizations/acme/issues/1/', project: { slug: 'web' } }] }],
    check: (r) => { assert.equal(r.data.issues[0].shortId, 'WEB-1'); assert.equal(r.data.issues[0].level, 'error'); assert.equal(r.data.project, 'web'); },
  },
  grafana: {
    params: { query: 'overview' }, urlIncludes: 'grafana.example.com/api/search?type=dash-db&limit=50&query=overview',
    responses: [{ body: [{ id: 1, uid: 'abc', title: 'Overview', url: '/d/abc/overview', folderTitle: 'General', tags: ['prod'], isStarred: false, type: 'dash-db' }] }],
    check: (r) => { assert.equal(r.data.dashboards[0].title, 'Overview'); assert.deepEqual(r.data.dashboards[0].tags, ['prod']); },
  },
  datadog: {
    params: {}, urlIncludes: 'api.datadoghq.com/api/v1/monitor?page=0&page_size=20',
    responses: [{ body: [{ id: 1, name: 'High CPU', type: 'metric alert', overall_state: 'Alert', priority: 2, created: '2026-11-01T00:00:00Z', modified: '2026-12-01T00:00:00Z' }] }],
    check: (r) => { assert.equal(r.data.monitors[0].name, 'High CPU'); assert.equal(r.data.monitors[0].overallState, 'Alert'); },
  },
  dynatrace: {
    params: {}, urlIncludes: 'env123.live.dynatrace.com/api/v2/problems?from=now-24h&pageSize=25',
    responses: [{ body: { totalCount: 1, pageSize: 25, problems: [{ problemId: 'p1', displayId: 'P-1', title: 'CPU saturation', status: 'OPEN', severityLevel: 'AVAILABILITY', impactLevel: 'SERVICE', startTime: 1764547200000, endTime: null }] } }],
    check: (r) => { assert.equal(r.data.problems[0].title, 'CPU saturation'); assert.equal(r.data.totalCount, 1); },
  },
  aws: {
    params: { region: 'eu-west-1' }, urlIncludes: 'lambda.eu-west-1.amazonaws.com/2015-03-31/functions?MaxItems=50',
    responses: [{ body: { Functions: [{ FunctionName: 'fn-one', FunctionArn: 'arn:aws:lambda:eu-west-1:111122223333:function:fn-one', Runtime: 'nodejs24.x', State: 'Active', Timeout: 10, MemorySize: 256, LastModified: '2026-12-01T00:00:00.000+0000' }], NextMarker: null } }],
    check: (r) => { assert.equal(r.data.functions[0].name, 'fn-one'); assert.equal(r.data.functions[0].runtime, 'nodejs24.x'); assert.equal(r.data.region, 'eu-west-1'); assert.equal(r.data.count, 1); },
  },
};

test('SaaS coverage: all 33 non-local catalog entries have adapters covering every catalog action (read-only)', () => {
  assert.equal(SaaS_CATALOG.length, 33);
  assert.equal(saasAdapters.length, 33);
  for (const entry of SaaS_CATALOG) {
    const adapter = byId.get(entry.id);
    assert.ok(adapter, `missing adapter ${entry.id}`);
    assert.equal(validateAdapterContract(adapter), adapter);
    for (const action of entry.actions) {
      const a = adapter.actions.find((x) => x.id === action.id);
      assert.ok(a, `${entry.id}: catalog action ${action.id} has no adapter action`);
      assert.equal(a.access, 'read');
      assert.equal(a.risk, 'low');
      assert.ok(a.input && a.input.type === 'object');
    }
    assert.equal(adapter.actions.every((a) => a.access === 'read' && a.risk === 'low'), true);
    assert.equal(adapter.capabilities.credentialGated, true);
  }
  assert.equal(Object.keys(PRIMARY).length, 33, 'a primary fixture exists for every SaaS adapter');
  const all = createCatalogAdapters();
  assert.equal(all.length, 40);
});

test('no credentials → configuration_required with remedy; fetch is never called (all 33 adapters, every action)', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; throw new Error('network must not be called without credentials'); };
  for (const adapter of saasAdapters) {
    // Every action: execute() checks the credential before anything else.
    for (const action of adapter.actions) {
      const r = await adapter.execute(action.id, {}, { fetchImpl });
      assert.equal(r.ok, false, `${adapter.id}.${action.id}`);
      assert.equal(r.error.code, 'configuration_required', `${adapter.id}.${action.id} -> ${r.error.code}`);
      assert.ok(r.error.remedy && r.error.remedy.length > 10, `${adapter.id} remedy`);
      assert.equal(r.error.details.missingConfiguration, true);
    }
    // Through invokeAdapter with valid params for the primary action.
    const fx = PRIMARY[adapter.id];
    const entry = CATALOG_ENTRIES.find((e) => e.id === adapter.id);
    const primaryId = fx.action ?? entry.primaryAction;
    const r = await invokeAdapter(adapter, primaryId, fx.params, { fetchImpl });
    assert.equal(r.ok, false, `${adapter.id} invoke without credentials`);
    assert.equal(r.error.code, 'configuration_required', `${adapter.id} invoke code ${r.error.code}`);
    assert.ok(r.error.remedy && r.error.remedy.length > 10, `${adapter.id} remedy`);
    assert.equal(r.error.details.missingConfiguration, true);
    const h = await adapter.healthCheck({ fetchImpl });
    assert.equal(h.ok, false, `${adapter.id} health without credentials`);
    assert.equal(h.error.code, 'configuration_required', `${adapter.id} health code`);
    assert.ok(h.error.remedy);
  }
  assert.equal(calls, 0, 'no network request may happen without credentials');
});

test('credential-gated request builders + parsers: one real-request fixture per provider (33)', async () => {
  for (const adapter of saasAdapters) {
    const fx = PRIMARY[adapter.id];
    assert.ok(fx, `fixture for ${adapter.id}`);
    const entry = CATALOG_ENTRIES.find((e) => e.id === adapter.id);
    const actionId = fx.action ?? entry.primaryAction;
    assert.ok(adapter.actions.some((a) => a.id === actionId));
    const { result, calls, remaining } = await runWithFetch(adapter, actionId, fx.params, { creds: CREDS[adapter.id], responses: fx.responses });
    assert.equal(result.ok, true, `${adapter.id}: ${JSON.stringify(result).slice(0, 400)}`);
    assert.equal(result.meta.live, true, `${adapter.id} meta.live`);
    assert.equal(result.meta.provider, adapter.id);
    assert.ok(result.meta.requestCount >= 1);
    assert.equal(calls.length, fx.responses.length, `${adapter.id}: expected ${fx.responses.length} requests, got ${calls.length}`);
    assert.equal(remaining, 0, `${adapter.id}: unused fixtures`);
    assert.ok(calls[0].url.includes(fx.urlIncludes), `${adapter.id}: URL ${calls[0].url} missing ${fx.urlIncludes}`);
    assert.equal(calls[0].redirect, 'error', `${adapter.id}: redirects refused`);
    fx.check(result, calls);
    assertNoSecretLeak(result, CREDS[adapter.id], adapter.id);
    if (adapter.id === 'trello') {
      // Trello's documented auth is in query params; the result envelope must not echo them.
      const text = JSON.stringify(result);
      assert.equal(text.includes('fixture-trello-key-123'), false);
      assert.equal(text.includes('fixture-trello-token-123'), false);
    }
  }
});

test('multi-step/follow-up operations: GitHub PR + checks, Notion page + blocks, Gmail metadata, Cloudflare zone', async () => {
  // GitHub pull request summary with check-runs follow-up.
  {
    const gh = byId.get('github');
    const { result, calls } = await runWithFetch(gh, 'pulls.summary', { owner: 'octo', repo: 'hello', pullNumber: 7 }, {
      creds: CREDS.github,
      responses: [
        { body: { number: 7, title: 'Add feature', state: 'open', draft: false, merged: false, user: { login: 'octo' }, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z', html_url: 'https://github.com/octo/hello/pull/7', head: { sha: 'abc123', ref: 'feature' }, base: { ref: 'main' } } },
        { body: { total_count: 1, check_runs: [{ name: 'ci', status: 'completed', conclusion: 'success', started_at: '2026-12-02T00:00:00Z', completed_at: '2026-12-02T00:01:00Z' }] } },
      ],
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.meta.requestCount, 2);
    assert.equal(calls[1].url, 'https://api.github.com/repos/octo/hello/commits/abc123/check-runs?per_page=50');
    assert.equal(result.data.pullRequest.number, 7);
    assert.equal(result.data.pullRequest.author, 'octo');
    assert.equal(result.data.checks.checkRuns[0].conclusion, 'success');
    assertNoSecretLeak(result, CREDS.github, 'github.pulls.summary');
  }
  // Notion page + block children follow-up.
  {
    const notion = byId.get('notion');
    const { result, calls } = await runWithFetch(notion, 'pages.get', { pageId: '00000000-0000-0000-0000-000000000001' }, {
      creds: CREDS.notion,
      responses: [
        { body: { id: '00000000-0000-0000-0000-000000000001', url: 'https://notion.so/page', created_time: '2026-12-01T00:00:00Z', last_edited_time: '2026-12-02T00:00:00Z', archived: false, properties: { Name: { type: 'title', title: [{ plain_text: 'Runbook' }] } } } },
        { body: { results: [{ id: 'block-1', type: 'paragraph', paragraph: { rich_text: [{ plain_text: 'Restart the service.' }] } }, { id: 'block-2', type: 'heading_2', heading_2: { rich_text: [{ plain_text: 'Checks' }] } }], has_more: false } },
      ],
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(calls[0].url, 'https://api.notion.com/v1/pages/00000000-0000-0000-0000-000000000001');
    assert.equal(calls[1].url, 'https://api.notion.com/v1/blocks/00000000-0000-0000-0000-000000000001/children?page_size=50');
    assert.equal(result.data.properties ?? result.data.page.properties.Name, 'Runbook');
    assert.match(result.data.blockText, /Restart the service/);
    assert.equal(result.meta.requestCount, 2);
    assert.equal(calls[0].headers['Notion-Version'], '2025-09-03');
  }
  // Gmail follow-up requests must use repeated metadataHeaders params.
  {
    const gmail = byId.get('gmail');
    const { result, calls } = await runWithFetch(gmail, 'messages.search', { limit: 1 }, {
      creds: CREDS.gmail,
      responses: [
        { body: { messages: [{ id: 'm1', threadId: 't1' }], resultSizeEstimate: 1 } },
        { body: { id: 'm1', threadId: 't1', payload: { headers: [{ name: 'Subject', value: 'Only metadata' }] } } },
      ],
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(calls.length, 2);
    const u = new URL(calls[1].url);
    assert.equal(u.searchParams.get('format'), 'metadata');
    assert.deepEqual(u.searchParams.getAll('metadataHeaders'), ['From', 'To', 'Subject', 'Date']);
    assert.equal(result.data.messages[0].subject, 'Only metadata');
  }
  // Cloudflare zone status.
  {
    const cf = byId.get('cloudflare');
    const { result } = await runWithFetch(cf, 'zone.get', { zoneId: '0123456789abcdef0123456789abcdef' }, {
      creds: CREDS.cloudflare,
      responses: [{ body: { success: true, result: { id: '0123456789abcdef0123456789abcdef', name: 'example.com', status: 'active', paused: false, plan: { name: 'Pro' }, name_servers: ['ns1.cloudflare.com'], type: 'full' } } }],
    });
    assert.equal(result.ok, true);
    assert.equal(result.data.nameServers[0], 'ns1.cloudflare.com');
  }
});

test('AWS SigV4 matches the published AWS documentation example signature', () => {
  const signed = signAwsV4({
    method: 'GET',
    url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08',
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
    region: 'us-east-1', service: 'iam', now: new Date('2015-08-30T12:36:00Z'),
  });
  assert.equal(signed.amzDate, '20150830T123600Z');
  assert.equal(signed.signedHeaders, 'content-type;host;x-amz-date');
  assert.equal(signed.credentialScope, '20150830/us-east-1/iam/aws4_request');
  assert.equal(signed.signature, '5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7');
  assert.match(signed.canonicalRequest, /^GET\n\/\nAction=ListUsers&Version=2010-05-08\n/);
  assert.match(signed.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20150830\/us-east-1\/iam\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d/);
});

test('AWS adapter: SigV4-signed Lambda list + STS identity from fixture fetch; no secrets in result; 403 mapping', async () => {
  const aws = byId.get('aws');
  const { result, calls } = await runWithFetch(aws, 'identity.verify', { region: 'us-east-1' }, {
    creds: CREDS.aws,
    responses: [{ body: '<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><GetCallerIdentityResult><Arn>arn:aws:iam::111122223333:role/ShallRead</Arn><UserId>AROAFIXTURE</UserId><Account>111122223333</Account></GetCallerIdentityResult></GetCallerIdentityResponse>' }],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.data.account, '111122223333');
  assert.equal(result.data.arn, 'arn:aws:iam::111122223333:role/ShallRead');
  assert.equal(calls[0].url, 'https://sts.us-east-1.amazonaws.com/?Action=GetCallerIdentity&Version=2011-06-15');
  assert.match(calls[0].headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIAFIXTUREEXAMPLE\/\d{8}\/us-east-1\/sts\/aws4_request/);
  assert.equal(calls[0].headers['X-Amz-Security-Token'], CREDS.aws.sessionToken);
  assertNoSecretLeak(result, CREDS.aws, 'aws.identity');

  const denied = await runWithFetch(aws, 'identity.verify', { region: 'us-east-1' }, {
    creds: CREDS.aws,
    responses: [{ status: 403, body: '<ErrorResponse><Error><Code>AccessDenied</Code><Message>Not authorized for sts:GetCallerIdentity</Message></Error></ErrorResponse>' }],
  });
  assert.equal(denied.result.ok, false);
  assert.equal(denied.result.error.code, 'forbidden');
  assert.match(denied.result.error.remedy, /sts:GetCallerIdentity/);
  assertNoSecretLeak(denied.result, CREDS.aws, 'aws.403');
});

test('HTTP error mapping, Slack ok:false mapping and credential redaction (no token/URL in error)', async () => {
  const gh = byId.get('github');
  const leaky401 = await runWithFetch(gh, 'repos.list', {}, {
    creds: CREDS.github,
    responses: [{ status: 401, body: { message: `Bad credentials for fixture-github-token-123 (request GET /user/repos)` } }],
  });
  assert.equal(leaky401.result.ok, false);
  assert.equal(leaky401.result.error.code, 'unauthorized');
  assert.match(leaky401.result.error.remedy, /Reconnect GitHub/);
  assert.equal(JSON.stringify(leaky401.result).includes('fixture-github-token-123'), false, 'echoed token is redacted');
  assert.match(leaky401.result.error.message, /\[redacted\]/);

  const forbidden = await runWithFetch(gh, 'repos.list', {}, { creds: CREDS.github, responses: [{ status: 403, body: { message: 'Resource not accessible' } }] });
  assert.equal(forbidden.result.error.code, 'forbidden');

  const limited = await runWithFetch(gh, 'repos.list', {}, { creds: CREDS.github, responses: [{ status: 429, body: { message: 'API rate limit exceeded' }, headers: { 'retry-after': '30' } }] });
  assert.equal(limited.result.error.code, 'rate_limited');
  assert.equal(limited.result.error.retryable, true);
  assert.equal(limited.result.error.details.retryAfter, '30');

  const serverError = await runWithFetch(gh, 'repos.list', {}, { creds: CREDS.github, responses: [{ status: 503, body: { message: 'Service unavailable' } }] });
  assert.equal(serverError.result.error.code, 'provider_unavailable');
  assert.equal(serverError.result.error.retryable, true);

  // Network error whose message includes the URL + token must not be echoed.
  let calls = 0;
  const throwingFetch = async (url) => { calls++; throw new Error(`connect failed for ${url}?token=fixture-github-token-123`); };
  const network = await invokeAdapter(gh, 'repos.list', {}, { credentials: { github: CREDS.github }, fetchImpl: throwingFetch });
  assert.equal(calls, 1);
  assert.equal(network.ok, false);
  assert.equal(network.error.code, 'provider_unavailable');
  assert.equal(network.error.message, 'Could not reach GitHub.');
  assert.equal(JSON.stringify(network).includes('fixture-github-token-123'), false);
  assert.equal(JSON.stringify(network).includes('api.github.com'), false);

  // Response shape the parser does not recognise → invalid_response, not silent success.
  const wrongShape = await runWithFetch(gh, 'repos.list', {}, { creds: CREDS.github, responses: [{ body: { message: 'not an array' } }] });
  assert.equal(wrongShape.result.ok, false);
  assert.equal(wrongShape.result.error.code, 'invalid_response');

  // Slack returns HTTP 200 with ok:false.
  const slack = byId.get('slack');
  for (const [slug, code] of [['invalid_auth', 'unauthorized'], ['missing_scope', 'forbidden'], ['ratelimited', 'rate_limited']]) {
    const r = await runWithFetch(slack, 'conversations.history', { channel: 'C0123456789' }, { creds: CREDS.slack, responses: [{ body: { ok: false, error: slug } }] });
    assert.equal(r.result.ok, false);
    assert.equal(r.result.error.code, code, `slack ${slug}`);
    assert.equal(JSON.stringify(r.result).includes('fixture-slack-token-123'), false);
  }
});

test('base URL policy: https required (loopback http only in dev), embedded credentials refused', async () => {
  assert.equal(validateProviderBaseUrl('https://grafana.example.com/'), 'https://grafana.example.com');
  assert.equal(validateProviderBaseUrl('http://127.0.0.1:3000/'), 'http://127.0.0.1:3000');
  assert.throws(() => validateProviderBaseUrl('http://grafana.example.com'), /must use https/);
  assert.throws(() => validateProviderBaseUrl('https://user:pass@grafana.example.com'), /must not embed credentials/);
  assert.throws(() => validateProviderBaseUrl('not a url'), /not a valid URL/);

  let called = 0;
  const r = await invokeAdapter(byId.get('grafana'), 'dashboards.search', {}, { credentials: { grafana: { baseUrl: 'http://grafana.example.com', token: 'fixture-grafana-token-123' } }, fetchImpl: async () => { called++; return new Response('{}'); } });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'invalid_request');
  assert.equal(called, 0);
});

test('credential alternatives: Jira email+apiToken Basic auth, Bitbucket app password, Grafana basic; getCredential callback', async () => {
  // Jira email + apiToken (Basic) with projects.list.
  const jira = byId.get('jira');
  const jCreds = { siteUrl: 'https://example.atlassian.net', email: 'octo@example.com', apiToken: 'fixture-jira-api-token-123' };
  const { result, calls } = await runWithFetch(jira, 'projects.list', {}, { creds: jCreds, responses: [{ body: { values: [{ id: '1', key: 'ENG', name: 'Engineering', projectTypeKey: 'software' }] } }] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(calls[0].headers.Authorization, `Basic ${Buffer.from('octo@example.com:fixture-jira-api-token-123').toString('base64')}`);
  assertNoSecretLeak(result, jCreds, 'jira.basic');
  assert.equal(result.data.projects[0].key, 'ENG');

  // Bitbucket username + app password (Basic) with repositories.list.
  const bb = byId.get('bitbucket');
  const bCreds = { username: 'octo@example.com', password: 'fixture-bitbucket-app-password' };
  const b = await runWithFetch(bb, 'repositories.list', {}, { creds: bCreds, responses: [{ body: { values: [] } }] });
  assert.equal(b.result.ok, true, JSON.stringify(b.result));
  assert.equal(b.calls[0].headers.Authorization, `Basic ${Buffer.from('octo@example.com:fixture-bitbucket-app-password').toString('base64')}`);

  // Grafana username + password (Basic) with dashboards.search.
  const graf = byId.get('grafana');
  const gCreds = { baseUrl: 'https://grafana.example.com', username: 'admin', password: 'fixture-grafana-password' };
  const g = await runWithFetch(graf, 'dashboards.search', {}, { creds: gCreds, responses: [{ body: [] }] });
  assert.equal(g.result.ok, true, JSON.stringify(g.result));
  assert.equal(g.calls[0].headers.Authorization, `Basic ${Buffer.from('admin:fixture-grafana-password').toString('base64')}`);

  // getCredential callback (host pulls the credential from secure storage).
  const gh = byId.get('github');
  let requestedId = null;
  const fetchImpl = async () => new Response(JSON.stringify([{ full_name: 'octo/hello', private: false, default_branch: 'main', archived: false, updated_at: '2026-12-01T00:00:00Z', html_url: 'https://github.com/octo/hello', permissions: {} }]), { status: 200, headers: { 'content-type': 'application/json' } });
  const viaCallback = await invokeAdapter(gh, 'repos.list', {}, { getCredential: async (id) => { requestedId = id; return CREDS.github; }, fetchImpl });
  assert.equal(viaCallback.ok, true, JSON.stringify(viaCallback));
  assert.equal(requestedId, 'github');

  // Flat credential object shape is accepted too.
  const flat = await invokeAdapter(gh, 'repos.list', {}, { credentials: { token: CREDS.github.token }, fetchImpl });
  assert.equal(flat.ok, true);
});

const HEALTH_FIXTURES = {
  aws: '<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>arn:aws:iam::111122223333:role/ShallRead</Arn><UserId>AROAFIXTURE</UserId><Account>111122223333</Account></GetCallerIdentityResult></GetCallerIdentityResponse>',
  'google-cloud': { sub: '123', email: 'dev@example.com' },
  'microsoft-azure': { value: [] },
  'huawei-cloud': { projects: [{ name: 'project-a' }] },
  cloudflare: { success: true, result: { status: 'active' } },
  digitalocean: { account: { uuid: 'acc-1', status: 'active' } },
  github: { login: 'octo', id: 1 },
  gitlab: { id: 1, username: 'octo', name: 'Octo' },
  bitbucket: { display_name: 'Octo', username: 'octo', uuid: '{u}' },
  circleci: { id: 'u1', login: 'octo', name: 'Octo' },
  vercel: { user: { id: 'u1', username: 'octo', name: 'Octo' } },
  netlify: { id: 'u1', full_name: 'Octo' },
  jira: { accountId: 'a1', displayName: 'Octo' },
  linear: { data: { viewer: { id: 'u1', name: 'Octo' } } },
  asana: { data: { gid: '1', name: 'Octo' } },
  trello: { id: 'm1', username: 'octo', fullName: 'Octo' },
  figma: { id: 'u1', handle: 'octo' },
  slack: { ok: true, team: 'T', user: 'octo', user_id: 'U1', team_id: 'T1' },
  'microsoft-teams': { id: 'u1', displayName: 'Octo' },
  discord: { id: '123456789012345678', username: 'shalbot', bot: true },
  gmail: { emailAddress: 'me@example.com', messagesTotal: 1, threadsTotal: 1 },
  'google-calendar': { items: [{ id: 'primary' }] },
  'google-drive': { user: { displayName: 'Octo', emailAddress: 'me@example.com' } },
  onedrive: { id: 'd1', driveType: 'personal', quota: { total: 100, used: 10 } },
  dropbox: { account_id: 'a1', name: { display_name: 'Octo' } },
  notion: { id: 'u1', name: 'Octo' },
  confluence: { accountId: 'a1', displayName: 'Octo' },
  sentry: [{ slug: 'acme' }],
  grafana: { id: 1, login: 'octo', orgId: 1 },
  datadog: { valid: true },
  dynatrace: { totalCount: 0 },
};

test('health checks: credential-gated probes run real request builders (fixtures); adapters without a probe stay honest', async () => {
  const noProbe = [];
  for (const adapter of saasAdapters) {
    if (!(adapter.id in HEALTH_FIXTURES)) { noProbe.push(adapter.id); continue; }
    const fixture = HEALTH_FIXTURES[adapter.id];
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), method: init.method });
      const isText = typeof fixture === 'string';
      return new Response(isText ? fixture : JSON.stringify(fixture), { status: 200, headers: { 'content-type': isText ? 'text/xml' : 'application/json' } });
    };
    const h = await adapter.healthCheck({ credentials: { [adapter.id]: CREDS[adapter.id] }, fetchImpl });
    assert.equal(h.ok, true, `${adapter.id} health: ${JSON.stringify(h).slice(0, 300)}`);
    assert.equal(h.data.connected, true, adapter.id);
    assert.equal(h.data.verified, true, adapter.id);
    assert.equal(calls.length, 1, `${adapter.id} health requests`);
    assertNoSecretLeak(h, CREDS[adapter.id], `${adapter.id}.health`);
  }
  // These two have no safe zero-parameter identity probe in this slice.
  assert.deepEqual(noProbe.sort(), ['azure-devops', 'hcp-terraform']);
  for (const id of noProbe) {
    let called = 0;
    const h = await byId.get(id).healthCheck({ credentials: { [id]: CREDS[id] }, fetchImpl: async () => { called++; return new Response('{}'); } });
    assert.equal(h.ok, true);
    assert.equal(h.data.verified, false);
    assert.equal(called, 0);
    assert.match(h.data.note, /Run a listed read action/i);
  }
});

test('account discovery and disconnect hooks are honest; disconnect removes only local credential via host callback', async () => {
  const gh = byId.get('github');
  assert.deepEqual((await gh.discoverAccounts({})).data, []);
  const accounts = await gh.discoverAccounts({ accounts: [{ id: 'acct-1', label: 'octo (work)' }] });
  assert.equal(accounts.ok, true);
  assert.equal(accounts.data[0].id, 'acct-1');
  assert.equal(accounts.data[0].connected, true);

  let removedId = null;
  const d = await gh.disconnect({ removeCredential: async (id) => { removedId = id; return true; } });
  assert.equal(d.ok, true);
  assert.equal(removedId, 'github');
  assert.equal(d.data.localCredentialRemoved, true);
  assert.equal(d.data.externalRevocationRequired, true);
  assert.ok(d.data.note.includes('revoke'));
  const noCallback = await gh.disconnect({});
  assert.equal(noCallback.data.localCredentialRemoved, false);
});

test('Slack search and other extra actions build the documented URLs/params', async () => {
  const slack = byId.get('slack');
  const search = await runWithFetch(slack, 'search.messages', { query: 'deployment failed', limit: 5 }, {
    creds: CREDS.slack,
    responses: [{ body: { ok: true, messages: { total: 1, matches: [{ text: 'deployment failed', ts: '1.2', channel: { id: 'C0123456789', name: 'ops' }, username: 'octo', permalink: 'https://slack.com/archives/C0123456789/p1' }] } } }],
  });
  assert.equal(search.result.ok, true, JSON.stringify(search.result));
  const u = new URL(search.calls[0].url);
  assert.equal(u.pathname, '/api/search.messages');
  assert.equal(u.searchParams.get('query'), 'deployment failed');
  assert.equal(u.searchParams.get('count'), '5');
  assert.equal(search.result.data.matches[0].channelName, 'ops');

  const gh = byId.get('github');
  const listProjects = await runWithFetch(byId.get('gitlab'), 'pipelines.list', { projectId: 'group/project' }, {
    creds: CREDS.gitlab,
    responses: [{ body: [{ id: 9, iid: 3, status: 'success', ref: 'main', sha: 'abc', web_url: 'https://gitlab.com/group/project/-/pipelines/9', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:05:00Z' }] }],
  });
  assert.equal(listProjects.result.ok, true, JSON.stringify(listProjects.result));
  assert.equal(listProjects.calls[0].url, 'https://gitlab.com/api/v4/projects/group%2Fproject/pipelines?per_page=10&order_by=id&sort=desc');
  assert.equal(listProjects.result.data.latest.status, 'success');
  assert.ok(gh.actions.some((a) => a.id === 'pulls.summary'));
});

test('Azure DevOps builds.list (catalog primary action) fixture parses build status', async () => {
  const azdo = byId.get('azure-devops');
  const { result, calls } = await runWithFetch(azdo, 'builds.list', { organization: 'acme-org', project: 'Project One' }, {
    creds: CREDS['azure-devops'],
    responses: [{ body: { value: [{ id: 101, buildNumber: '20261221.1', status: 'completed', result: 'succeeded', sourceBranch: 'refs/heads/main', queueTime: '2026-12-21T10:00:00Z', finishTime: '2026-12-21T10:05:00Z', definition: { name: 'CI' }, requestedFor: { displayName: 'Octo' } }] } }],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(calls[0].url.includes('/acme-org/Project%20One/_apis/build/builds?api-version=7.1&%24top=20&queryOrder=finishTimeDescending'), calls[0].url);
  assert.equal(result.data.builds[0].buildNumber, '20261221.1');
  assert.equal(result.data.latest.result, 'succeeded');
  assert.equal(result.data.latest.definition, 'CI');
  assertNoSecretLeak(result, CREDS['azure-devops'], 'azure-devops.builds');
});
