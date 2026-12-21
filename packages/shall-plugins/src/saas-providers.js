// shall-plugins / V6.5 — declarative HTTP request builders and response parsers
// for the 32 non-AWS cloud/SaaS catalog entries. (AWS lives in saas-adapters.js
// because it needs SigV4 request signing.)
//
// Every operation builds a real request against the provider's documented API
// and parses the real response shape. None of these has been live-verified:
// no provider credentials exist in this workspace. Without a credential the
// runtime returns configuration_required and performs no network call.
//
// Endpoints were checked against current official documentation where noted in
// the catalog `docs` links and the V6.5 handoff. Limits are intentionally small
// and bounded; every action is read-only.

import { actionInput, AdapterError, ERROR_CODES } from './adapter-contract.js';

const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
const I = (min, max, def, description) => ({ type: 'integer', min, max, default: def, description });
const B = (def, description) => ({ type: 'boolean', default: def, description });
const bearer = (field = 'accessToken') => (cred) => ({ Authorization: `Bearer ${cred[field]}` });
const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
const base64 = (v) => Buffer.from(v).toString('base64');

function confluenceBase(cred) {
  const site = String(cred.siteUrl ?? '').replace(/\/+$/, '');
  return site.endsWith('/wiki') ? site : `${site}/wiki`;
}

function stripHtml(html, max) {
  const text = String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
  return text.slice(0, max);
}

function wrap(provider, fn) {
  return (primary, helpers) => {
    try { return fn(primary, helpers); }
    catch (error) {
      if (error instanceof AdapterError) throw error;
      throw new AdapterError(ERROR_CODES.INVALID_RESPONSE, `${provider} returned a response shape this adapter does not recognise.`, { remedy: 'Check the provider API version and adapter documentation.' });
    }
  };
}

function nonEmptyStringList(v) { return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.length) : []; }

function slackOk(d) {
  if (!d || d.ok !== true) {
    const slug = String(d?.error ?? 'unknown_error');
    if (/invalid_auth|not_authed|token_revoked|account_inactive|invalid_auth|org_login_required/i.test(slug)) {
      throw new AdapterError(ERROR_CODES.UNAUTHORIZED, `Slack rejected the token (${slug}).`, { remedy: 'Reconnect Slack and approve the read scopes for this workspace.' });
    }
    if (/missing_scope|not_allowed_token_type|ekm_access_denied|not_in_channel|channel_not_found/i.test(slug)) {
      throw new AdapterError(ERROR_CODES.FORBIDDEN, `Slack refused the request (${slug}).`, { remedy: 'Grant the needed read scope and approve a channel the token can see (search.messages needs a user token with search:read).' });
    }
    if (/ratelimited/i.test(slug)) throw new AdapterError(ERROR_CODES.RATE_LIMITED, 'Slack rate-limited the request.', { remedy: 'Wait before retrying.', retryable: true });
    throw new AdapterError(ERROR_CODES.ADAPTER_ERROR, `Slack returned ${slug}.`, { remedy: 'Check the selected channel and token scopes.' });
  }
  return d;
}

function cloudflareOk(data) {
  if (data && data.success === false) {
    const msg = Array.isArray(data.errors) ? data.errors.map((e) => e?.message).filter(Boolean).join('; ') : '';
    throw new AdapterError(ERROR_CODES.ADAPTER_ERROR, `Cloudflare reported an API error${msg ? `: ${msg.slice(0, 200)}` : '.'}`, { remedy: 'Check the API token scopes and the selected zone.' });
  }
  return data;
}

function graphqlResult(provider, data) {
  if (Array.isArray(data?.errors) && data.errors.length) {
    const msg = data.errors.map((e) => e?.message).filter(Boolean).join('; ').slice(0, 240);
    throw new AdapterError(ERROR_CODES.ADAPTER_ERROR, `${provider} GraphQL error: ${msg || 'unknown error'}`, { remedy: 'Check the token scopes and the selected team.' });
  }
  return data?.data;
}

// ---------------------------------------------------------------------------
// Provider specs
// ---------------------------------------------------------------------------

export const SAAS_SPECS = [
  // 02 — Google Cloud --------------------------------------------------------
  {
    id: 'google-cloud',
    baseUrl: 'https://run.googleapis.com',
    credentialFields: [{ name: 'accessToken', label: 'Google OAuth access token (Cloud Run read-only scope)', secret: true }],
    credentialAlternatives: [['accessToken']],
    authHeaders: bearer('accessToken'),
    timeoutMs: 15000,
    operations: {
      'run.services.list': {
        title: 'List Cloud Run services',
        description: 'List Cloud Run services in one project and region with readiness state and URI.',
        input: actionInput({
          project: S('Google Cloud project ID', { minLength: 6, maxLength: 30, pattern: '^[a-z][a-z0-9-]{4,28}[a-z0-9]$' }),
          location: S('Region such as us-central1', { pattern: '^[a-z]+-[a-z]+[0-9]+$' }),
          limit: I(1, 100, 50, 'Page size'),
        }, ['project', 'location']),
        requests: (p) => [{ path: `/v2/projects/${encodeURIComponent(p.project)}/locations/${encodeURIComponent(p.location)}/services`, query: { pageSize: p.limit ?? 50 } }],
        parse: wrap('Google Cloud', ([r], { params }) => {
          const services = Array.isArray(r.data?.services) ? r.data.services.slice(0, 100).map((s) => ({
            name: String(s.name ?? '').split('/').pop(), uri: s.uri ?? null,
            latestReadyRevision: s.latestReadyRevision ? String(s.latestReadyRevision).split('/').pop() : null,
            creator: s.creator ?? null, lastModifier: s.lastModifier ?? null,
            state: s.terminalCondition?.state ?? null, updateTime: s.updateTime ?? null,
          })) : [];
          return { project: params.project, location: params.location, services, count: services.length, nextPageToken: r.data?.nextPageToken ?? null };
        }),
      },
      'projects.list': {
        title: 'List visible projects',
        description: 'List projects the granted token can see (resourcemanager.projects.list).',
        input: actionInput({ limit: I(1, 100, 50, 'Page size') }),
        requests: (p) => [{ url: 'https://cloudresourcemanager.googleapis.com/v1/projects', query: { pageSize: p.limit ?? 50 } }],
        parse: wrap('Google Cloud', ([r]) => {
          const projects = Array.isArray(r.data?.projects) ? r.data.projects.slice(0, 100).map((x) => ({ projectId: x.projectId ?? null, name: x.name ?? null, projectNumber: x.projectNumber ?? null, lifecycleState: x.lifecycleState ?? null })) : [];
          return { projects, count: projects.length, nextPageToken: r.data?.nextPageToken ?? null };
        }),
      },
    },
    health: {
      request: () => ({ url: 'https://www.googleapis.com/oauth2/v3/userinfo' }),
      parse: (d) => ({ subject: d?.sub ?? null, email: d?.email ?? null }),
    },
  },

  // 03 — Microsoft Azure -----------------------------------------------------
  {
    id: 'microsoft-azure',
    baseUrl: 'https://management.azure.com',
    credentialFields: [{ name: 'accessToken', label: 'Azure Resource Manager delegated access token (MSAL)', secret: true }],
    credentialAlternatives: [['accessToken']],
    authHeaders: bearer('accessToken'),
    operations: {
      'resourceGroups.list': {
        title: 'List resource groups',
        description: 'List resource groups in the selected subscription with location and provisioning state.',
        input: actionInput({
          subscriptionId: S('Azure subscription ID (GUID)', { pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' }),
        }, ['subscriptionId']),
        requests: (p) => [{ path: `/subscriptions/${encodeURIComponent(p.subscriptionId)}/resourcegroups`, query: { 'api-version': '2021-04-01' } }],
        parse: wrap('Azure', ([r], { params }) => {
          const groups = Array.isArray(r.data?.value) ? r.data.value.slice(0, 200).map((g) => ({
            id: g.id ?? null, name: g.name ?? null, location: g.location ?? null, provisioningState: g.properties?.provisioningState ?? null,
          })) : [];
          return { subscriptionId: params.subscriptionId, resourceGroups: groups, count: groups.length, nextLink: r.data?.nextLink ?? null };
        }),
      },
      'subscriptions.list': {
        title: 'List subscriptions',
        description: 'List subscriptions the signed-in account can access, for subscription selection.',
        input: actionInput({}),
        requests: () => [{ path: '/subscriptions', query: { 'api-version': '2022-12-01' } }],
        parse: wrap('Azure', ([r]) => {
          const subscriptions = Array.isArray(r.data?.value) ? r.data.value.slice(0, 200).map((s) => ({
            subscriptionId: s.subscriptionId ?? null, displayName: s.displayName ?? null, state: s.state ?? null,
          })) : [];
          return { subscriptions, count: subscriptions.length, nextLink: r.data?.nextLink ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/subscriptions', query: { 'api-version': '2022-12-01' } }),
      parse: (d) => ({ subscriptionsVisible: Array.isArray(d?.value) ? d.value.length : null }),
    },
  },

  // 04 — Huawei Cloud --------------------------------------------------------
  {
    id: 'huawei-cloud',
    baseUrl: (cred, p) => `https://ecs.${p.region}.myhuaweicloud.com`,
    credentialFields: [
      { name: 'token', label: 'Huawei Cloud IAM temporary token (X-Auth-Token) from KooCLI/SSO', secret: true },
      { name: 'projectId', label: 'Default project ID (optional; can be passed per action)', secret: false },
    ],
    credentialAlternatives: [['token']],
    authHeaders: (cred) => ({ 'X-Auth-Token': cred.token }),
    operations: {
      'ecs.list': {
        title: 'List ECS instances',
        description: 'List ECS servers in a project and region with status, flavor and addresses.',
        input: actionInput({
          region: S('Huawei Cloud region, e.g. eu-west-101', { pattern: '^[a-z0-9-]{2,32}$' }),
          projectId: S('Project ID (optional when the credential carries one)', { pattern: '^[A-Za-z0-9_-]{1,80}$' }),
          limit: I(1, 100, 50, 'Page size'),
        }, ['region']),
        validate: (p, { cred }) => (p.projectId ?? cred.projectId ? null : 'projectId is required (pass it in the action or store it with the credential).'),
        requests: (p, { cred }) => [{ path: `/v2.1/${encodeURIComponent(p.projectId ?? cred.projectId)}/servers/detail`, query: { limit: p.limit ?? 50 } }],
        parse: wrap('Huawei Cloud', ([r]) => {
          const servers = Array.isArray(r.data?.servers) ? r.data.servers.slice(0, 100).map((s) => ({
            id: s.id ?? null, name: s.name ?? null, status: s.status ?? null, flavor: s.flavor?.id ?? null,
            created: s.created ?? null, updated: s.updated ?? null,
            addresses: s.addresses ?? null,
          })) : [];
          return { servers, count: Array.isArray(r.data?.servers) ? r.data.servers.length : 0, truncated: false };
        }),
      },
    },
    health: {
      request: () => ({ url: 'https://iam.myhuaweicloud.com/v3/auth/projects' }),
      parse: (d) => ({ projectsVisible: Array.isArray(d?.projects) ? d.projects.length : 0, projectNames: Array.isArray(d?.projects) ? d.projects.slice(0, 10).map((p) => p.name) : [] }),
    },
  },

  // 05 — Cloudflare ----------------------------------------------------------
  {
    id: 'cloudflare',
    baseUrl: 'https://api.cloudflare.com/client/v4',
    credentialFields: [{ name: 'apiToken', label: 'Cloudflare API token (Zone:Read)', secret: true }],
    credentialAlternatives: [['apiToken']],
    authHeaders: (cred) => ({ Authorization: `Bearer ${cred.apiToken}` }),
    operations: {
      'zones.list': {
        title: 'List allowed zones',
        description: 'List zones visible to the token with status, plan and account.',
        input: actionInput({ limit: I(1, 50, 50, 'Zones per page') }),
        requests: (p) => [{ path: '/zones', query: { per_page: p.limit ?? 50, page: 1 } }],
        parse: wrap('Cloudflare', ([r]) => {
          const d = cloudflareOk(r.data);
          const zones = Array.isArray(d?.result) ? d.result.slice(0, 50).map((z) => ({
            id: z.id ?? null, name: z.name ?? null, status: z.status ?? null, paused: Boolean(z.paused),
            type: z.type ?? null, plan: z.plan?.name ?? null, accountName: z.account?.name ?? null,
          })) : [];
          return { zones, count: zones.length, resultInfo: d?.result_info ?? null };
        }),
      },
      'zone.get': {
        title: 'Show zone status',
        description: 'Show one zone\'s status, paused flag, plan and name servers.',
        input: actionInput({ zoneId: S('32-hex Cloudflare zone ID', { pattern: '^[a-f0-9]{32}$' }) }, ['zoneId']),
        requests: (p) => [{ path: `/zones/${p.zoneId}` }],
        parse: wrap('Cloudflare', ([r]) => {
          const d = cloudflareOk(r.data); const z = d?.result ?? {};
          return { id: z.id ?? null, name: z.name ?? null, status: z.status ?? null, paused: Boolean(z.paused), plan: z.plan?.name ?? null, nameServers: z.name_servers ?? null, type: z.type ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/user/tokens/verify' }),
      parse: (d) => ({ tokenStatus: d?.result?.status ?? null }),
    },
    revocationUrl: 'https://dash.cloudflare.com/profile/api-tokens',
  },

  // 06 — DigitalOcean --------------------------------------------------------
  {
    id: 'digitalocean',
    baseUrl: 'https://api.digitalocean.com',
    credentialFields: [{ name: 'token', label: 'DigitalOcean personal access token (read scope)', secret: true }],
    credentialAlternatives: [['token']],
    authHeaders: bearer('token'),
    operations: {
      'droplets.list': {
        title: 'List droplets',
        description: 'List authorized droplets with region slug, status, size and public IPv4 address.',
        input: actionInput({ limit: I(1, 200, 50, 'Droplets per page'), page: I(1, 100, 1, 'Page number') }),
        requests: (p) => [{ path: '/v2/droplets', query: { per_page: p.limit ?? 50, page: p.page ?? 1 } }],
        parse: wrap('DigitalOcean', ([r]) => {
          const droplets = Array.isArray(r.data?.droplets) ? r.data.droplets.slice(0, 200).map((d) => ({
            id: d.id ?? null, name: d.name ?? null, status: d.status ?? null, region: d.region?.slug ?? null,
            sizeSlug: d.size_slug ?? null, vcpus: d.vcpus ?? null, memory: d.memory ?? null, disk: d.disk ?? null,
            createdAt: d.created_at ?? null,
            publicIpv4: (d.networks?.v4 ?? []).find((n) => n.type === 'public')?.ip_address ?? null,
          })) : [];
          return { droplets, count: droplets.length, total: r.data?.meta?.total ?? null, nextPageUrl: r.data?.links?.pages?.next ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/v2/account' }),
      parse: (d) => ({ accountUuid: d?.account?.uuid ?? null, accountStatus: d?.account?.status ?? null }),
    },
    revocationUrl: 'https://cloud.digitalocean.com/account/api/tokens',
  },

  // 07 — GitHub --------------------------------------------------------------
  {
    id: 'github',
    baseUrl: 'https://api.github.com',
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    credentialFields: [{ name: 'token', label: 'GitHub token (PAT, OAuth, device-flow or installation token)', secret: true }],
    credentialAlternatives: [['token']],
    authHeaders: bearer('token'),
    operations: {
      'repos.list': {
        title: 'List accessible repositories',
        description: 'List repositories the token can access with visibility, default branch and permissions.',
        input: actionInput({ limit: I(1, 100, 50, 'Repositories per page') }),
        requests: (p) => [{ path: '/user/repos', query: { per_page: p.limit ?? 50, sort: 'updated', affiliation: 'owner,collaborator,organization_member' } }],
        parse: wrap('GitHub', ([r]) => {
          const repos = Array.isArray(r.data) ? r.data.slice(0, 100).map((x) => ({
            fullName: x.full_name ?? null, private: Boolean(x.private), defaultBranch: x.default_branch ?? null,
            archived: Boolean(x.archived), updatedAt: x.updated_at ?? null, htmlUrl: x.html_url ?? null,
            permissions: x.permissions ?? null,
          })) : null;
          if (!repos) throw new Error('expected array');
          return { repositories: repos, count: repos.length };
        }),
      },
      'pulls.summary': {
        title: 'Summarize pull request and checks',
        description: 'Read one pull request and the check runs for its head commit.',
        input: actionInput({
          owner: S('Repository owner / organization', { pattern: '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$' }),
          repo: S('Repository name', { pattern: '^[A-Za-z0-9_.-]{1,100}$' }),
          pullNumber: I(1, 100000000, undefined, 'Pull request number'),
        }, ['owner', 'repo', 'pullNumber']),
        validate: (p) => (p.repo === '.' || p.repo === '..' ? 'repo must be a repository name, not a dot path.' : null),
        requests: (p) => [{ path: `/repos/${p.owner}/${p.repo}/pulls/${p.pullNumber}` }],
        followUp: (primary, p) => {
          const pr = primary[0]?.data;
          if (!pr?.head?.sha) return [];
          return [{ path: `/repos/${p.owner}/${p.repo}/commits/${encodeURIComponent(pr.head.sha)}/check-runs`, query: { per_page: 50 } }];
        },
        parse: wrap('GitHub', ([prResp], { followUps }) => {
          const pr = prResp.data ?? {};
          const checks = followUps[0]?.data;
          const runs = Array.isArray(checks?.check_runs) ? checks.check_runs.slice(0, 50).map((c) => ({
            name: c.name ?? null, status: c.status ?? null, conclusion: c.conclusion ?? null,
            startedAt: c.started_at ?? null, completedAt: c.completed_at ?? null,
          })) : [];
          return {
            pullRequest: {
              number: pr.number ?? null, title: pr.title ?? null, state: pr.state ?? null, draft: Boolean(pr.draft),
              merged: Boolean(pr.merged), author: pr.user?.login ?? null, createdAt: pr.created_at ?? null,
              updatedAt: pr.updated_at ?? null, htmlUrl: pr.html_url ?? null, headSha: pr.head?.sha ?? null,
              headRef: pr.head?.ref ?? null, baseRef: pr.base?.ref ?? null,
            },
            checks: { totalCount: checks?.total_count ?? runs.length, checkRuns: runs },
          };
        }),
      },
    },
    health: {
      request: () => ({ path: '/user' }),
      parse: (d) => ({ login: d?.login ?? null, id: d?.id ?? null }),
    },
    revocationUrl: 'https://github.com/settings/applications',
  },

  // 08 — GitLab --------------------------------------------------------------
  {
    id: 'gitlab',
    baseUrl: (cred) => cred.baseUrl ?? 'https://gitlab.com',
    credentialFields: [
      { name: 'token', label: 'GitLab personal access token (read_api) or OAuth token', secret: true },
      { name: 'tokenType', label: 'Token type: "oauth" or "pat" (default)', secret: false },
      { name: 'baseUrl', label: 'Self-managed GitLab base URL (optional; https only)', secret: false },
    ],
    credentialAlternatives: [['token']],
    authHeaders: (cred) => (cred.tokenType === 'oauth' ? { Authorization: `Bearer ${cred.token}` } : { 'PRIVATE-TOKEN': cred.token }),
    operations: {
      'projects.list': {
        title: 'List projects',
        description: 'List projects the token is a member of with path, visibility and last activity.',
        input: actionInput({ limit: I(1, 100, 50, 'Projects per page') }),
        requests: (p) => [{ path: '/api/v4/projects', query: { membership: 'true', simple: 'true', per_page: p.limit ?? 50, order_by: 'last_activity_at' } }],
        parse: wrap('GitLab', ([r]) => {
          const projects = Array.isArray(r.data) ? r.data.slice(0, 100).map((x) => ({
            id: x.id ?? null, pathWithNamespace: x.path_with_namespace ?? null, webUrl: x.web_url ?? null,
            defaultBranch: x.default_branch ?? null, visibility: x.visibility ?? null, lastActivityAt: x.last_activity_at ?? null,
          })) : null;
          if (!projects) throw new Error('expected array');
          return { projects, count: projects.length };
        }),
      },
      'pipelines.list': {
        title: 'List recent pipelines',
        description: 'Show the most recent pipelines for a project with status, ref and SHA.',
        input: actionInput({
          projectId: S('Project numeric ID or path such as group/project', { pattern: '^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*$' }),
          limit: I(1, 20, 10, 'Pipelines per page'),
        }, ['projectId']),
        requests: (p) => [{ path: `/api/v4/projects/${encodeURIComponent(p.projectId)}/pipelines`, query: { per_page: p.limit ?? 10, order_by: 'id', sort: 'desc' } }],
        parse: wrap('GitLab', ([r]) => {
          const pipelines = Array.isArray(r.data) ? r.data.slice(0, 20).map((x) => ({
            id: x.id ?? null, iid: x.iid ?? null, status: x.status ?? null, ref: x.ref ?? null, sha: x.sha ?? null,
            webUrl: x.web_url ?? null, createdAt: x.created_at ?? null, updatedAt: x.updated_at ?? null,
          })) : null;
          if (!pipelines) throw new Error('expected array');
          return { pipelines, count: pipelines.length, latest: pipelines[0] ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/api/v4/user' }),
      parse: (d) => ({ username: d?.username ?? null, id: d?.id ?? null, name: d?.name ?? null }),
    },
    revocationUrl: 'https://gitlab.com/-/user_settings/applications',
  },

  // 09 — Bitbucket -----------------------------------------------------------
  {
    id: 'bitbucket',
    baseUrl: 'https://api.bitbucket.org',
    credentialFields: [
      { name: 'accessToken', label: 'Bitbucket access token (workspace / repository / OAuth)', secret: true, required: false },
      { name: 'username', label: 'Atlassian account email (for app password Basic auth)', secret: false, required: false },
      { name: 'password', label: 'Bitbucket app password (Basic auth)', secret: true, required: false },
    ],
    credentialAlternatives: [['accessToken'], ['username', 'password']],
    authHeaders: (cred) => (cred.accessToken ? { Authorization: `Bearer ${cred.accessToken}` } : { Authorization: basic(cred.username, cred.password) }),
    operations: {
      'repositories.list': {
        title: 'List accessible repositories',
        description: 'List repositories the token can access with full name, visibility and last update.',
        input: actionInput({ limit: I(1, 100, 50, 'Repositories per page') }),
        requests: (p) => [{ path: '/2.0/repositories', query: { pagelen: p.limit ?? 50, sort: '-updated_on' } }],
        parse: wrap('Bitbucket', ([r]) => {
          const repositories = Array.isArray(r.data?.values) ? r.data.values.slice(0, 100).map((x) => ({
            fullName: x.full_name ?? null, slug: x.slug ?? null, uuid: x.uuid ?? null, isPrivate: Boolean(x.is_private),
            defaultBranch: x.mainbranch?.name ?? null, updatedOn: x.updated_on ?? null, htmlUrl: x.links?.html?.href ?? null,
          })) : [];
          return { repositories, count: repositories.length, next: r.data?.next ?? null };
        }),
      },
      'pullRequests.list': {
        title: 'List open pull requests',
        description: 'List open pull requests in a repository with source/destination branches and author.',
        input: actionInput({
          workspace: S('Bitbucket workspace slug', { pattern: '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$' }),
          repo: S('Repository slug', { pattern: '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$' }),
          limit: I(1, 50, 20, 'Pull requests per page'),
        }, ['workspace', 'repo']),
        requests: (p) => [{ path: `/2.0/repositories/${p.workspace}/${p.repo}/pullrequests`, query: { state: 'OPEN', pagelen: p.limit ?? 20 } }],
        parse: wrap('Bitbucket', ([r]) => {
          const pullRequests = Array.isArray(r.data?.values) ? r.data.values.slice(0, 50).map((x) => ({
            id: x.id ?? null, title: x.title ?? null, state: x.state ?? null,
            author: x.author?.display_name ?? null, sourceBranch: x.source?.branch?.name ?? null,
            destinationBranch: x.destination?.branch?.name ?? null, updatedOn: x.updated_on ?? null,
            htmlUrl: x.links?.html?.href ?? null,
          })) : [];
          return { pullRequests, count: pullRequests.length, next: r.data?.next ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/2.0/user' }),
      parse: (d) => ({ displayName: d?.display_name ?? null, username: d?.username ?? null, uuid: d?.uuid ?? null }),
    },
    revocationUrl: 'https://bitbucket.org/account/settings/app-passwords/',
  },

  // 10 — Azure DevOps --------------------------------------------------------
  {
    id: 'azure-devops',
    baseUrl: 'https://dev.azure.com',
    credentialFields: [
      { name: 'pat', label: 'Azure DevOps personal access token (Basic auth)', secret: true, required: false },
      { name: 'accessToken', label: 'Microsoft Entra OAuth access token (Bearer)', secret: true, required: false },
    ],
    credentialAlternatives: [['pat'], ['accessToken']],
    authHeaders: (cred) => (cred.pat ? { Authorization: `Basic ${base64(`:${cred.pat}`)}` } : { Authorization: `Bearer ${cred.accessToken}` }),
    operations: {
      'projects.list': {
        title: 'List projects',
        description: 'List projects in an organization with state and visibility.',
        input: actionInput({
          organization: S('Azure DevOps organization name', { pattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,100}$' }),
          limit: I(1, 50, 50, 'Projects per page'),
        }, ['organization']),
        requests: (p) => [{ path: `/${encodeURIComponent(p.organization)}/_apis/projects`, query: { 'api-version': '7.1', $top: p.limit ?? 50 } }],
        parse: wrap('Azure DevOps', ([r]) => {
          const projects = Array.isArray(r.data?.value) ? r.data.value.slice(0, 50).map((x) => ({
            id: x.id ?? null, name: x.name ?? null, state: x.state ?? null, visibility: x.visibility ?? null, lastUpdateTime: x.lastUpdateTime ?? null,
          })) : [];
          return { projects, count: projects.length };
        }),
      },
      'builds.list': {
        title: 'List recent builds',
        description: 'List the most recent builds for a project with result, status and source branch.',
        input: actionInput({
          organization: S('Azure DevOps organization name', { pattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,100}$' }),
          project: S('Project name or ID', { minLength: 1, maxLength: 150, pattern: '^[A-Za-z0-9][A-Za-z0-9 ._%-]{0,149}$' }),
          limit: I(1, 50, 20, 'Builds per page'),
        }, ['organization', 'project']),
        requests: (p) => [{ path: `/${encodeURIComponent(p.organization)}/${encodeURIComponent(p.project)}/_apis/build/builds`, query: { 'api-version': '7.1', $top: p.limit ?? 20, queryOrder: 'finishTimeDescending' } }],
        parse: wrap('Azure DevOps', ([r]) => {
          const builds = Array.isArray(r.data?.value) ? r.data.value.slice(0, 50).map((x) => ({
            id: x.id ?? null, buildNumber: x.buildNumber ?? null, status: x.status ?? null, result: x.result ?? null,
            sourceBranch: x.sourceBranch ?? null, queueTime: x.queueTime ?? null, finishTime: x.finishTime ?? null,
            definition: x.definition?.name ?? null, requestedFor: x.requestedFor?.displayName ?? null,
          })) : [];
          return { builds, count: builds.length, latest: builds[0] ?? null };
        }),
      },
    },
    revocationUrl: 'https://dev.azure.com/_usersSettings/tokens',
  },

  // 11 — CircleCI ------------------------------------------------------------
  {
    id: 'circleci',
    baseUrl: 'https://circleci.com',
    credentialFields: [{ name: 'token', label: 'CircleCI personal API token', secret: true }],
    credentialAlternatives: [['token']],
    authHeaders: (cred) => ({ 'Circle-Token': cred.token }),
    operations: {
      'pipelines.recent': {
        title: 'Show recent pipelines',
        description: 'List recent pipelines for a project with state, number, branch and revision.',
        input: actionInput({
          projectSlug: S('Project slug such as gh/your-org/your-repo', { pattern: '^[a-z0-9][a-z0-9-]*(?:/[A-Za-z0-9_.-]{1,100}){2,4}$' }),
          branch: S('Optional branch filter', { maxLength: 200, pattern: '^[A-Za-z0-9._/-]{1,200}$' }),
        }, ['projectSlug']),
        requests: (p) => [{ path: `/api/v2/project/${p.projectSlug}/pipeline`, query: { branch: p.branch } }],
        parse: wrap('CircleCI', ([r]) => {
          const pipelines = Array.isArray(r.data?.items) ? r.data.items.slice(0, 20).map((x) => ({
            id: x.id ?? null, number: x.number ?? null, state: x.state ?? null, createdAt: x.created_at ?? null,
            branch: x.vcs?.branch ?? null, revision: x.vcs?.revision ?? null, actor: x.trigger?.actor?.login ?? null,
          })) : [];
          return { pipelines, count: pipelines.length, latest: pipelines[0] ?? null, nextPageToken: r.data?.next_page_token ?? null };
        }),
      },
      'pipeline.workflows': {
        title: 'List pipeline workflows',
        description: 'List workflows for a pipeline with status and timing.',
        input: actionInput({ pipelineId: S('Pipeline UUID', { pattern: '^[0-9a-fA-F-]{36}$' }) }, ['pipelineId']),
        requests: (p) => [{ path: `/api/v2/pipeline/${p.pipelineId}/workflow` }],
        parse: wrap('CircleCI', ([r]) => {
          const workflows = Array.isArray(r.data?.items) ? r.data.items.slice(0, 50).map((x) => ({
            id: x.id ?? null, name: x.name ?? null, status: x.status ?? null, createdAt: x.created_at ?? null, stoppedAt: x.stopped_at ?? null,
          })) : [];
          return { workflows, count: workflows.length, nextPageToken: r.data?.next_page_token ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/api/v2/me' }),
      parse: (d) => ({ id: d?.id ?? null, login: d?.login ?? null, name: d?.name ?? null }),
    },
    revocationUrl: 'https://app.circleci.com/settings/user/tokens',
  },

  // 14 — Vercel --------------------------------------------------------------
  {
    id: 'vercel',
    baseUrl: 'https://api.vercel.com',
    credentialFields: [{ name: 'token', label: 'Vercel access token', secret: true }],
    credentialAlternatives: [['token']],
    authHeaders: bearer('token'),
    operations: {
      'deployments.latest': {
        title: 'Show latest deployment',
        description: 'Read the most recent deployments for a project and surface the latest state and URL.',
        input: actionInput({
          projectId: S('Vercel project ID', { pattern: '^[A-Za-z0-9_-]{1,100}$' }),
          teamId: S('Optional team ID', { pattern: '^[A-Za-z0-9_-]{1,100}$' }),
          limit: I(1, 20, 5, 'Deployments to inspect'),
        }, ['projectId']),
        requests: (p) => [{ path: '/v6/deployments', query: { projectId: p.projectId, teamId: p.teamId, limit: p.limit ?? 5 } }],
        parse: wrap('Vercel', ([r]) => {
          const deployments = Array.isArray(r.data?.deployments) ? r.data.deployments.slice(0, 20).map((d) => ({
            uid: d.uid ?? null, name: d.name ?? null, url: d.url ?? null, state: d.state ?? null, readyState: d.readyState ?? null,
            target: d.target ?? null, createdAt: d.created ?? d.createdAt ?? null,
            commitSha: d.meta?.githubCommitSha ?? null, commitMessage: d.meta?.githubCommitMessage ?? null,
          })) : [];
          return { deployments, latest: deployments[0] ?? null, count: deployments.length };
        }),
      },
      'projects.list': {
        title: 'List projects',
        description: 'List projects visible to the token with framework and latest update.',
        input: actionInput({ teamId: S('Optional team ID', { pattern: '^[A-Za-z0-9_-]{1,100}$' }), limit: I(1, 50, 20, 'Projects per page') }),
        requests: (p) => [{ path: '/v9/projects', query: { limit: p.limit ?? 20, teamId: p.teamId } }],
        parse: wrap('Vercel', ([r]) => {
          const projects = Array.isArray(r.data?.projects) ? r.data.projects.slice(0, 50).map((x) => ({
            id: x.id ?? null, name: x.name ?? null, framework: x.framework ?? null, updatedAt: x.updatedAt ?? null,
          })) : [];
          return { projects, count: projects.length };
        }),
      },
    },
    health: {
      request: () => ({ path: '/v2/user' }),
      parse: (d) => ({ id: d?.user?.id ?? null, username: d?.user?.username ?? null, name: d?.user?.name ?? null }),
    },
    revocationUrl: 'https://vercel.com/account/tokens',
  },

  // 15 — Netlify -------------------------------------------------------------
  {
    id: 'netlify',
    baseUrl: 'https://api.netlify.com',
    credentialFields: [{ name: 'token', label: 'Netlify personal access token', secret: true }],
    credentialAlternatives: [['token']],
    authHeaders: bearer('token'),
    operations: {
      'sites.list': {
        title: 'List sites',
        description: 'List sites visible to the token with URL, state and latest published deploy.',
        input: actionInput({}),
        requests: () => [{ path: '/api/v1/sites', query: { per_page: 50, page: 1 } }],
        parse: wrap('Netlify', ([r]) => {
          const sites = Array.isArray(r.data) ? r.data.slice(0, 50).map((s) => ({
            id: s.id ?? null, name: s.name ?? null, url: s.url ?? null, sslUrl: s.ssl_url ?? null, state: s.state ?? null,
            createdAt: s.created_at ?? null, updatedAt: s.updated_at ?? null,
            publishedDeploy: s.published_deploy ? { id: s.published_deploy.id ?? null, state: s.published_deploy.state ?? null, publishedAt: s.published_deploy.published_at ?? null } : null,
          })) : [];
          return { sites, count: sites.length };
        }),
      },
      'deployments.list': {
        title: 'List recent deployments',
        description: 'List recent deployments for a site with state, context and publish time.',
        input: actionInput({
          siteId: S('Netlify site ID', { pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{5,80}$' }),
          limit: I(1, 50, 10, 'Deployments per page'),
        }, ['siteId']),
        requests: (p) => [{ path: `/api/v1/sites/${encodeURIComponent(p.siteId)}/deploys`, query: { per_page: p.limit ?? 10, page: 1 } }],
        parse: wrap('Netlify', ([r]) => {
          const deployments = Array.isArray(r.data) ? r.data.slice(0, 50).map((d) => ({
            id: d.id ?? null, state: d.state ?? null, context: d.context ?? null, branch: d.branch ?? null,
            createdAt: d.created_at ?? null, publishedAt: d.published_at ?? null, deployUrl: d.deploy_ssl_url ?? d.ssl_url ?? null,
          })) : [];
          return { deployments, latest: deployments[0] ?? null, count: deployments.length };
        }),
      },
    },
    health: {
      request: () => ({ path: '/api/v1/user' }),
      parse: (d) => ({ id: d?.id ?? null, fullName: d?.full_name ?? null }),
    },
    revocationUrl: 'https://app.netlify.com/user/applications#personal-access-tokens',
  },

  // 16 — HCP Terraform -------------------------------------------------------
  {
    id: 'hcp-terraform',
    baseUrl: (cred) => cred.baseUrl ?? 'https://app.terraform.io',
    credentialFields: [
      { name: 'token', label: 'HCP Terraform API token', secret: true },
      { name: 'baseUrl', label: 'Terraform Enterprise base URL (optional; https only)', secret: false },
    ],
    credentialAlternatives: [['token']],
    authHeaders: bearer('token'),
    operations: {
      'workspaces.list': {
        title: 'List workspaces',
        description: 'List workspaces in an organization with locked and execution-mode attributes.',
        input: actionInput({
          organization: S('HCP Terraform organization name', { pattern: '^[A-Za-z0-9_-]{1,90}$' }),
          limit: I(1, 50, 20, 'Workspaces per page'),
        }, ['organization']),
        requests: (p) => [{ path: `/api/v2/organizations/${p.organization}/workspaces`, query: { 'page[size]': p.limit ?? 20 } }],
        parse: wrap('HCP Terraform', ([r]) => {
          const workspaces = Array.isArray(r.data?.data) ? r.data.data.slice(0, 50).map((w) => ({
            id: w.id ?? null, name: w.attributes?.name ?? null, locked: Boolean(w.attributes?.locked),
            executionMode: w.attributes?.['execution-mode'] ?? null, updatedAt: w.attributes?.['updated-at'] ?? null,
          })) : [];
          return { workspaces, count: workspaces.length, nextPage: r.data?.links?.next ?? null };
        }),
      },
      'runs.latest': {
        title: 'Show latest run status',
        description: 'Show the most recent run for a workspace with status, source and timestamps.',
        input: actionInput({
          organization: S('HCP Terraform organization name', { pattern: '^[A-Za-z0-9_-]{1,90}$' }),
          workspace: S('Workspace name', { pattern: '^[A-Za-z0-9_.-]{1,90}$' }),
        }, ['organization', 'workspace']),
        requests: (p) => [{ path: `/api/v2/organizations/${p.organization}/workspaces/${p.workspace}/runs`, query: { 'page[size]': 1 } }],
        parse: wrap('HCP Terraform', ([r], { params }) => {
          const run = Array.isArray(r.data?.data) ? r.data.data[0] : null;
          return {
            latest: run ? {
              id: run.id ?? null, status: run.attributes?.status ?? null, message: run.attributes?.message ?? null,
              createdAt: run.attributes?.['created-at'] ?? null, hasChanges: run.attributes?.['has-changes'] ?? null,
              isDestroy: run.attributes?.['is-destroy'] ?? null, source: run.attributes?.source ?? null,
            } : null,
            organization: params.organization, workspaceName: params.workspace,
          };
        }),
      },
    },
    revocationUrl: 'https://app.terraform.io/app/settings/tokens',
  },

  // 17 — Jira ----------------------------------------------------------------
  {
    id: 'jira',
    baseUrl: (cred) => cred.siteUrl,
    credentialFields: [
      { name: 'siteUrl', label: 'Atlassian site URL, e.g. https://your-site.atlassian.net', secret: false },
      { name: 'accessToken', label: 'Atlassian 3LO OAuth access token (Bearer)', secret: true, required: false },
      { name: 'email', label: 'Atlassian account email (for API-token Basic auth)', secret: false, required: false },
      { name: 'apiToken', label: 'Atlassian API token (Basic auth)', secret: true, required: false },
    ],
    credentialAlternatives: [['siteUrl', 'accessToken'], ['siteUrl', 'email', 'apiToken']],
    authHeaders: (cred) => (cred.accessToken ? { Authorization: `Bearer ${cred.accessToken}` } : { Authorization: basic(cred.email, cred.apiToken) }),
    operations: {
      'projects.list': {
        title: 'List projects',
        description: 'List visible Jira projects with key, name and project type.',
        input: actionInput({ limit: I(1, 50, 50, 'Projects per page') }),
        requests: (p) => [{ path: '/rest/api/3/project/search', query: { maxResults: p.limit ?? 50, startAt: 0 } }],
        parse: wrap('Jira', ([r]) => {
          const projects = Array.isArray(r.data?.values) ? r.data.values.slice(0, 50).map((x) => ({
            id: x.id ?? null, key: x.key ?? null, name: x.name ?? null, projectTypeKey: x.projectTypeKey ?? null,
          })) : [];
          return { projects, count: projects.length, isLast: r.data?.isLast ?? null };
        }),
      },
      'issues.search': {
        title: 'Search issues',
        description: 'Search issues with JQL using the current /rest/api/3/search/jql endpoint.',
        input: actionInput({
          jql: S('JQL query (default: assignee = currentUser() ORDER BY updated DESC)', { maxLength: 500 }),
          limit: I(1, 50, 20, 'Issues per page'),
        }),
        requests: (p) => [{
          path: '/rest/api/3/search/jql',
          query: { jql: p.jql ?? 'assignee = currentUser() ORDER BY updated DESC', maxResults: p.limit ?? 20, fields: 'summary,status,assignee,priority,updated' },
        }],
        parse: wrap('Jira', ([r]) => {
          const issues = Array.isArray(r.data?.issues) ? r.data.issues.slice(0, 50).map((i) => ({
            key: i.key ?? null, summary: i.fields?.summary ?? null, status: i.fields?.status?.name ?? null,
            assignee: i.fields?.assignee?.displayName ?? null, priority: i.fields?.priority?.name ?? null, updated: i.fields?.updated ?? null,
          })) : [];
          return { issues, count: issues.length, nextPageToken: r.data?.nextPageToken ?? null, isLast: r.data?.isLast ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/rest/api/3/myself' }),
      parse: (d) => ({ accountId: d?.accountId ?? null, displayName: d?.displayName ?? null }),
    },
    revocationUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
  },

  // 18 — Linear --------------------------------------------------------------
  {
    id: 'linear',
    baseUrl: 'https://api.linear.app',
    credentialFields: [
      { name: 'apiKey', label: 'Linear personal API key or OAuth access token', secret: true },
      { name: 'tokenType', label: 'Use "oauth" for OAuth access tokens; omit for a personal API key', secret: false },
    ],
    credentialAlternatives: [['apiKey']],
    authHeaders: (cred) => (cred.tokenType === 'oauth' ? { Authorization: `Bearer ${cred.apiKey}` } : { Authorization: cred.apiKey }),
    operations: {
      'issues.assigned': {
        title: 'List assigned issues by team',
        description: 'GraphQL query for the viewer\'s assigned issues in one team with state and priority.',
        input: actionInput({
          teamKey: S('Linear team key such as ENG', { pattern: '^[A-Z][A-Z0-9]{0,9}$' }),
          limit: I(1, 50, 25, 'Issues to return'),
        }, ['teamKey']),
        requests: (p) => [{
          method: 'POST', path: '/graphql',
          body: {
            query: `query AssignedIssues($teamKey: String!, $first: Int!) {
  viewer {
    assignedIssues(first: $first, filter: { team: { key: { eq: $teamKey } } }) {
      nodes { identifier title url priority updatedAt state { name type } team { key name } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`,
            variables: { teamKey: p.teamKey, first: p.limit ?? 25 },
          },
        }],
        parse: wrap('Linear', ([r]) => {
          const d = graphqlResult('Linear', r.data);
          const conn = d?.viewer?.assignedIssues;
          const issues = Array.isArray(conn?.nodes) ? conn.nodes.map((i) => ({
            identifier: i.identifier ?? null, title: i.title ?? null, url: i.url ?? null, priority: i.priority ?? null,
            updatedAt: i.updatedAt ?? null, state: i.state?.name ?? null, team: i.team?.key ?? null,
          })) : [];
          return { issues, count: issues.length, pageInfo: conn?.pageInfo ?? null };
        }),
      },
      'teams.list': {
        title: 'List teams',
        description: 'List teams visible to the token with key and name.',
        input: actionInput({ limit: I(1, 50, 50, 'Teams to return') }),
        requests: (p) => [{
          method: 'POST', path: '/graphql',
          body: { query: 'query Teams($first: Int!) { teams(first: $first) { nodes { id key name } } }', variables: { first: p.limit ?? 50 } },
        }],
        parse: wrap('Linear', ([r]) => {
          const d = graphqlResult('Linear', r.data);
          const teams = Array.isArray(d?.teams?.nodes) ? d.teams.nodes.slice(0, 50).map((t) => ({ id: t.id ?? null, key: t.key ?? null, name: t.name ?? null })) : [];
          return { teams, count: teams.length };
        }),
      },
    },
    health: {
      request: () => ({ method: 'POST', path: '/graphql', body: { query: 'query { viewer { id name } }' } }),
      parse: (d) => { const v = graphqlResult('Linear', d)?.viewer ?? {}; return { id: v.id ?? null, name: v.name ?? null }; },
    },
    revocationUrl: 'https://linear.app/settings/api',
  },

  // 19 — Asana ---------------------------------------------------------------
  {
    id: 'asana',
    baseUrl: 'https://app.asana.com/api/1.0',
    credentialFields: [{ name: 'accessToken', label: 'Asana OAuth access token or personal access token', secret: true }],
    credentialAlternatives: [['accessToken']],
    authHeaders: bearer('accessToken'),
    operations: {
      'tasks.list': {
        title: 'List project tasks',
        description: 'List tasks in a project with completion, due date and assignee.',
        input: actionInput({
          projectGid: S('Asana project GID (numeric)', { pattern: '^[0-9]{1,30}$' }),
          limit: I(1, 50, 50, 'Tasks per page'),
        }, ['projectGid']),
        requests: (p) => [{ path: `/projects/${p.projectGid}/tasks`, query: { limit: p.limit ?? 50, opt_fields: 'name,completed,due_on,assignee.name' } }],
        parse: wrap('Asana', ([r]) => {
          const tasks = Array.isArray(r.data?.data) ? r.data.data.slice(0, 50).map((t) => ({
            gid: t.gid ?? null, name: t.name ?? null, completed: Boolean(t.completed), dueOn: t.due_on ?? null, assignee: t.assignee?.name ?? null,
          })) : [];
          return { tasks, count: tasks.length, nextPage: r.data?.next_page ?? null };
        }),
      },
      'projects.list': {
        title: 'List projects in a workspace',
        description: 'List projects visible in a workspace (for project selection).',
        input: actionInput({
          workspaceGid: S('Asana workspace GID (numeric)', { pattern: '^[0-9]{1,30}$' }),
          limit: I(1, 50, 50, 'Projects per page'),
        }, ['workspaceGid']),
        requests: (p) => [{ path: '/projects', query: { workspace: p.workspaceGid, limit: p.limit ?? 50, opt_fields: 'name,archived,color' } }],
        parse: wrap('Asana', ([r]) => {
          const projects = Array.isArray(r.data?.data) ? r.data.data.slice(0, 50).map((x) => ({
            gid: x.gid ?? null, name: x.name ?? null, archived: Boolean(x.archived), color: x.color ?? null,
          })) : [];
          return { projects, count: projects.length, nextPage: r.data?.next_page ?? null };
        }),
      },
      'workspaces.list': {
        title: 'List workspaces',
        description: 'List workspaces visible to the token.',
        input: actionInput({ limit: I(1, 100, 100, 'Workspaces per page') }),
        requests: (p) => [{ path: '/workspaces', query: { limit: p.limit ?? 100, opt_fields: 'name,is_organization' } }],
        parse: wrap('Asana', ([r]) => {
          const workspaces = Array.isArray(r.data?.data) ? r.data.data.slice(0, 100).map((x) => ({
            gid: x.gid ?? null, name: x.name ?? null, isOrganization: Boolean(x.is_organization),
          })) : [];
          return { workspaces, count: workspaces.length, nextPage: r.data?.next_page ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/users/me', query: { opt_fields: 'name,gid' } }),
      parse: (d) => ({ gid: d?.data?.gid ?? null, name: d?.data?.name ?? null }),
    },
    revocationUrl: 'https://app.asana.com/0/my-apps',
  },

  // 20 — Trello --------------------------------------------------------------
  {
    id: 'trello',
    baseUrl: 'https://api.trello.com',
    credentialFields: [
      { name: 'apiKey', label: 'Trello API key', secret: true },
      { name: 'token', label: 'Trello user token', secret: true },
    ],
    credentialAlternatives: [['apiKey', 'token']],
    // Trello authenticates with query parameters (documented); the runtime never
    // logs request URLs and scrubs credential values from error text.
    authHeaders: () => ({}),
    operations: {
      'boards.list': {
        title: 'List your boards',
        description: 'List open boards for the authenticated Trello member.',
        input: actionInput({}),
        requests: (p, { cred }) => [{ path: '/1/members/me/boards', query: { fields: 'name,url,closed', filter: 'open', key: cred.apiKey, token: cred.token } }],
        parse: wrap('Trello', ([r]) => {
          const boards = Array.isArray(r.data) ? r.data.slice(0, 100).map((b) => ({ id: b.id ?? null, name: b.name ?? null, url: b.url ?? null, closed: Boolean(b.closed) })) : [];
          return { boards, count: boards.length };
        }),
      },
      'board.view': {
        title: 'Show board lists and cards',
        description: 'Read the lists and cards of a board with name, list membership and URL.',
        input: actionInput({ boardId: S('Trello board ID (24-hex or short link)', { pattern: '^[A-Za-z0-9]{8,32}$' }) }, ['boardId']),
        requests: (p, { cred }) => [
          { path: `/1/boards/${p.boardId}/lists`, query: { fields: 'id,name,pos,closed', key: cred.apiKey, token: cred.token } },
          { path: `/1/boards/${p.boardId}/cards`, query: { fields: 'id,name,idList,closed,url,dateLastActivity', key: cred.apiKey, token: cred.token } },
        ],
        parse: wrap('Trello', ([listsResp, cardsResp]) => {
          const lists = (Array.isArray(listsResp.data) ? listsResp.data : []).filter((l) => !l.closed).slice(0, 100).map((l) => ({ id: l.id ?? null, name: l.name ?? null, pos: l.pos ?? null })).sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0));
          const cards = (Array.isArray(cardsResp.data) ? cardsResp.data : []).filter((c) => !c.closed).slice(0, 500).map((c) => ({
            id: c.id ?? null, name: c.name ?? null, listId: c.idList ?? null, url: c.url ?? null, lastActivity: c.dateLastActivity ?? null,
          }));
          return { lists, cards, count: cards.length };
        }),
      },
    },
    health: {
      request: (cred) => ({ path: '/1/members/me', query: { fields: 'id,username,fullName', key: cred.apiKey, token: cred.token } }),
      parse: (d) => ({ id: d?.id ?? null, username: d?.username ?? null, fullName: d?.fullName ?? null }),
    },
    revocationUrl: 'https://trello.com/u/me/account',
  },

  // 21 — Figma ---------------------------------------------------------------
  {
    id: 'figma',
    baseUrl: 'https://api.figma.com',
    credentialFields: [
      { name: 'pat', label: 'Figma personal access token (X-Figma-Token)', secret: true, required: false },
      { name: 'accessToken', label: 'Figma OAuth access token (Bearer)', secret: true, required: false },
    ],
    credentialAlternatives: [['pat'], ['accessToken']],
    authHeaders: (cred) => (cred.pat ? { 'X-Figma-Token': cred.pat } : { Authorization: `Bearer ${cred.accessToken}` }),
    operations: {
      'file.metadata': {
        title: 'Read file metadata',
        description: 'Read name, editor type, version and last-modified time for a file.',
        input: actionInput({ fileKey: S('Figma file key from the file URL', { pattern: '^[A-Za-z0-9_-]{6,80}$' }) }, ['fileKey']),
        requests: (p) => [{ path: `/v1/files/${p.fileKey}`, query: { depth: 1 } }],
        parse: wrap('Figma', ([r]) => ({
          name: r.data?.name ?? null, editorType: r.data?.editorType ?? null, version: r.data?.version ?? null,
          lastModified: r.data?.lastModified ?? null, thumbnailUrl: r.data?.thumbnailUrl ?? null, role: r.data?.role ?? null,
        })),
      },
      'nodes.inspect': {
        title: 'Inspect design nodes',
        description: 'Read selected nodes (bounded depth) with their type, name and children.',
        input: actionInput({
          fileKey: S('Figma file key', { pattern: '^[A-Za-z0-9_-]{6,80}$' }),
          ids: S('Comma-separated node ids such as 0:1,12:345', { pattern: '^[0-9]+:[0-9]+(?:,[0-9]+:[0-9]+){0,9}$' }),
          depth: I(1, 3, 2, 'Tree depth (1–3)'),
        }, ['fileKey', 'ids']),
        requests: (p) => [{ path: `/v1/files/${p.fileKey}/nodes`, query: { ids: p.ids, depth: p.depth ?? 2 } }],
        parse: wrap('Figma', ([r]) => {
          const nodes = r.data?.nodes && typeof r.data.nodes === 'object'
            ? Object.entries(r.data.nodes).slice(0, 10).map(([id, entry]) => {
              const doc = entry?.document ?? {};
              const flat = [];
              const walk = (n, level) => {
                if (!n || flat.length >= 100 || level > 3) return;
                flat.push({ id: n.id ?? null, type: n.type ?? null, name: n.name ?? null });
                for (const child of n.children ?? []) walk(child, level + 1);
              };
              walk(doc, 0);
              return { id, name: doc.name ?? null, type: doc.type ?? null, nodes: flat };
            }) : [];
          return { fileName: r.data?.name ?? null, version: r.data?.version ?? null, nodes };
        }),
      },
    },
    health: {
      request: () => ({ path: '/v1/me' }),
      parse: (d) => ({ id: d?.id ?? null, handle: d?.handle ?? null }),
    },
    revocationUrl: 'https://www.figma.com/settings',
  },

  // 22 — Slack ---------------------------------------------------------------
  {
    id: 'slack',
    baseUrl: 'https://slack.com/api',
    credentialFields: [{ name: 'token', label: 'Slack bot or user token', secret: true }],
    credentialAlternatives: [['token']],
    authHeaders: bearer('token'),
    operations: {
      'conversations.history': {
        title: 'Show channel messages',
        description: 'Read recent messages from an approved channel (bounded, untrusted text).',
        input: actionInput({
          channel: S('Channel ID such as C0123456789', { pattern: '^[CGD][A-Z0-9]{5,24}$' }),
          limit: I(1, 100, 20, 'Messages per page'),
        }, ['channel']),
        requests: (p) => [{ path: '/conversations.history', query: { channel: p.channel, limit: p.limit ?? 20 } }],
        parse: wrap('Slack', ([r], { params }) => {
          const d = slackOk(r.data);
          const messages = Array.isArray(d.messages) ? d.messages.slice(0, 100).map((m) => ({
            ts: m.ts ?? null, user: m.user ?? null, text: typeof m.text === 'string' ? m.text.slice(0, 4000) : null,
            type: m.type ?? null, subtype: m.subtype ?? null,
          })) : [];
          return { channel: params.channel, messages, count: messages.length, hasMore: Boolean(d.has_more), nextCursor: d.response_metadata?.next_cursor ?? null, untrustedContent: true };
        }),
      },
      'conversations.list': {
        title: 'List channels',
        description: 'List conversations visible to the token with membership and member count.',
        input: actionInput({ limit: I(1, 200, 100, 'Channels per page') }),
        requests: (p) => [{ path: '/conversations.list', query: { limit: p.limit ?? 100, types: 'public_channel,private_channel', exclude_archived: 'true' } }],
        parse: wrap('Slack', ([r]) => {
          const d = slackOk(r.data);
          const channels = Array.isArray(d.channels) ? d.channels.slice(0, 200).map((c) => ({
            id: c.id ?? null, name: c.name ?? null, isPrivate: Boolean(c.is_private), isMember: Boolean(c.is_member),
            numMembers: c.num_members ?? null, purpose: c.purpose?.value ?? null,
          })) : [];
          return { channels, count: channels.length, nextCursor: d.response_metadata?.next_cursor ?? null };
        }),
      },
      'search.messages': {
        title: 'Search messages',
        description: 'Search messages the user can see (requires a user token with search:read).',
        input: actionInput({
          query: S('Slack search query', { minLength: 1, maxLength: 300 }),
          limit: I(1, 20, 20, 'Matches to return'),
        }, ['query']),
        requests: (p) => [{ path: '/search.messages', query: { query: p.query, count: p.limit ?? 20 } }],
        parse: wrap('Slack', ([r]) => {
          const d = slackOk(r.data);
          const matches = Array.isArray(d.messages?.matches) ? d.messages.matches.slice(0, 20).map((m) => ({
            text: typeof m.text === 'string' ? m.text.slice(0, 2000) : null, ts: m.ts ?? null,
            channelId: m.channel?.id ?? null, channelName: m.channel?.name ?? null, username: m.username ?? null, permalink: m.permalink ?? null,
          })) : [];
          return { matches, count: matches.length, total: d.messages?.total ?? null, untrustedContent: true };
        }),
      },
    },
    health: {
      request: () => ({ path: '/auth.test' }),
      parse: (d) => { const okd = slackOk(d); return { team: okd.team ?? null, user: okd.user ?? null, userId: okd.user_id ?? null, teamId: okd.team_id ?? null }; },
    },
    revocationUrl: 'https://my.slack.com/apps',
  },

  // 23 — Microsoft Teams -----------------------------------------------------
  {
    id: 'microsoft-teams',
    baseUrl: 'https://graph.microsoft.com/v1.0',
    credentialFields: [{ name: 'accessToken', label: 'Microsoft Graph delegated access token (MSAL)', secret: true }],
    credentialAlternatives: [['accessToken']],
    authHeaders: bearer('accessToken'),
    operations: {
      'teams.list': {
        title: 'List teams',
        description: 'List teams the signed-in user has joined.',
        input: actionInput({}),
        requests: () => [{ path: '/me/joinedTeams' }],
        parse: wrap('Microsoft Teams', ([r]) => {
          const teams = Array.isArray(r.data?.value) ? r.data.value.slice(0, 100).map((t) => ({ id: t.id ?? null, displayName: t.displayName ?? null, description: t.description ?? null })) : [];
          return { teams, count: teams.length, nextLink: r.data?.['@odata.nextLink'] ?? null };
        }),
      },
      'channels.list': {
        title: 'List channels',
        description: 'List channels of a selected team with membership type.',
        input: actionInput({ teamId: S('Microsoft Teams team ID (GUID)', { pattern: '^[0-9a-fA-F-]{36}$' }) }, ['teamId']),
        requests: (p) => [{ path: `/teams/${p.teamId}/channels` }],
        parse: wrap('Microsoft Teams', ([r]) => {
          const channels = Array.isArray(r.data?.value) ? r.data.value.slice(0, 200).map((c) => ({
            id: c.id ?? null, displayName: c.displayName ?? null, description: c.description ?? null, membershipType: c.membershipType ?? null,
          })) : [];
          return { channels, count: channels.length, nextLink: r.data?.['@odata.nextLink'] ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/me' }),
      parse: (d) => ({ id: d?.id ?? null, displayName: d?.displayName ?? null, userPrincipalName: d?.userPrincipalName ?? null }),
    },
    revocationUrl: 'https://myapps.microsoft.com/',
  },

  // 24 — Discord -------------------------------------------------------------
  {
    id: 'discord',
    baseUrl: 'https://discord.com/api/v10',
    credentialFields: [{ name: 'botToken', label: 'Discord bot token for an approved app installation', secret: true }],
    credentialAlternatives: [['botToken']],
    authHeaders: (cred) => ({ Authorization: `Bot ${cred.botToken}` }),
    operations: {
      'guilds.list': {
        title: 'List guilds',
        description: 'List guilds the bot/app installation can see, with permissions summary.',
        input: actionInput({}),
        requests: () => [{ path: '/users/@me/guilds' }],
        parse: wrap('Discord', ([r]) => {
          const guilds = Array.isArray(r.data) ? r.data.slice(0, 200).map((g) => ({ id: g.id ?? null, name: g.name ?? null, owner: Boolean(g.owner), permissions: g.permissions ?? null, features: Array.isArray(g.features) ? g.features.slice(0, 10) : [] })) : [];
          return { guilds, count: guilds.length };
        }),
      },
      'channels.list': {
        title: 'List guild channels',
        description: 'List channels of a guild with type, position and parent category.',
        input: actionInput({ guildId: S('Discord guild (server) ID', { pattern: '^[0-9]{15,22}$' }) }, ['guildId']),
        requests: (p) => [{ path: `/guilds/${p.guildId}/channels` }],
        parse: wrap('Discord', ([r]) => {
          const typeNames = { 0: 'text', 2: 'voice', 4: 'category', 5: 'announcement', 13: 'stage', 15: 'forum', 16: 'media' };
          const channels = Array.isArray(r.data) ? r.data.slice(0, 500).map((c) => ({
            id: c.id ?? null, name: c.name ?? null, type: c.type ?? null, typeName: typeNames[c.type] ?? 'other',
            position: c.position ?? null, parentId: c.parent_id ?? null,
          })).sort((a, b) => (a.position ?? 0) - (b.position ?? 0)) : [];
          return { channels, count: channels.length };
        }),
      },
    },
    health: {
      request: () => ({ path: '/users/@me' }),
      parse: (d) => ({ id: d?.id ?? null, username: d?.username ?? null, bot: Boolean(d?.bot) }),
    },
    revocationUrl: 'https://discord.com/developers/applications',
  },

  // 25 — Gmail ---------------------------------------------------------------
  {
    id: 'gmail',
    baseUrl: 'https://gmail.googleapis.com/gmail/v1',
    credentialFields: [{ name: 'accessToken', label: 'Google OAuth access token with gmail.metadata scope', secret: true }],
    credentialAlternatives: [['accessToken']],
    authHeaders: bearer('accessToken'),
    maxFollowUps: 10,
    operations: {
      'messages.search': {
        title: 'Search message metadata',
        description: 'Search with a Gmail query and read headers only (contents and bodies are never requested).',
        input: actionInput({
          query: S('Gmail search query (default: in:inbox)', { maxLength: 512 }),
          limit: I(1, 10, 10, 'Messages to inspect (max 10)'),
        }),
        requests: (p) => [{ path: '/users/me/messages', query: { q: p.query ?? 'in:inbox', maxResults: p.limit ?? 10 } }],
        followUp: (primary, p) => {
          const ids = Array.isArray(primary[0]?.data?.messages) ? primary[0].data.messages.map((m) => m.id).filter(Boolean).slice(0, p.limit ?? 10) : [];
          return ids.map((id) => ({
            path: `/users/me/messages/${encodeURIComponent(id)}`,
            query: { format: 'metadata', metadataHeaders: ['From', 'To', 'Subject', 'Date'] },
          }));
        },
        parse: wrap('Gmail', ([listResp], { followUps }) => {
          const messages = followUps.map((f) => {
            const d = f.data ?? {};
            const headers = {};
            for (const h of d.payload?.headers ?? []) {
              if (['from', 'to', 'subject', 'date'].includes(String(h?.name ?? '').toLowerCase())) headers[String(h.name).toLowerCase()] = String(h.value ?? '').slice(0, 500);
            }
            return { id: d.id ?? null, threadId: d.threadId ?? null, from: headers.from ?? null, to: headers.to ?? null, subject: headers.subject ?? null, date: headers.date ?? null, labelIds: Array.isArray(d.labelIds) ? d.labelIds.slice(0, 20) : [], snippet: typeof d.snippet === 'string' ? d.snippet.slice(0, 300) : null };
          });
          return { messages, count: messages.length, resultSizeEstimate: listResp.data?.resultSizeEstimate ?? null, nextPageToken: listResp.data?.nextPageToken ?? null, metadataOnly: true };
        }),
      },
    },
    health: {
      request: () => ({ path: '/users/me/profile' }),
      parse: (d) => ({ emailAddress: d?.emailAddress ?? null, messagesTotal: d?.messagesTotal ?? null, threadsTotal: d?.threadsTotal ?? null }),
    },
    revocationUrl: 'https://myaccount.google.com/permissions',
  },

  // 26 — Google Calendar -----------------------------------------------------
  {
    id: 'google-calendar',
    baseUrl: 'https://www.googleapis.com/calendar/v3',
    credentialFields: [{ name: 'accessToken', label: 'Google OAuth access token (calendar.events.readonly)', secret: true }],
    credentialAlternatives: [['accessToken']],
    authHeaders: bearer('accessToken'),
    operations: {
      'events.upcoming': {
        title: 'Show upcoming events',
        description: 'List upcoming events from a selected calendar ordered by start time.',
        input: actionInput({
          calendarId: S('Calendar ID (default "primary")', { maxLength: 300 }),
          timeMin: S('ISO start time (default: now)', { maxLength: 40 }),
          limit: I(1, 50, 10, 'Events to return'),
        }),
        validate: (p) => (p.timeMin === undefined || !Number.isNaN(Date.parse(p.timeMin)) ? null : 'timeMin must be an ISO 8601 date-time.'),
        requests: (p, { ctx }) => [{
          path: `/calendars/${encodeURIComponent(p.calendarId ?? 'primary')}/events`,
          query: {
            timeMin: p.timeMin ?? new Date(ctx?.now ? Number(ctx.now) : Date.now()).toISOString(),
            singleEvents: 'true', orderBy: 'startTime', maxResults: p.limit ?? 10,
          },
        }],
        parse: wrap('Google Calendar', ([r]) => {
          const events = Array.isArray(r.data?.items) ? r.data.items.slice(0, 50).map((e) => ({
            id: e.id ?? null, summary: e.summary ?? null, status: e.status ?? null,
            start: e.start?.dateTime ?? e.start?.date ?? null, end: e.end?.dateTime ?? e.end?.date ?? null,
            location: e.location ?? null, htmlLink: e.htmlLink ?? null, organizer: e.organizer?.email ?? null,
          })) : [];
          return { events, count: events.length, nextPageToken: r.data?.nextPageToken ?? null };
        }),
      },
      'calendarList.list': {
        title: 'List calendars',
        description: 'List calendars visible to the token for calendar selection.',
        input: actionInput({}),
        requests: () => [{ path: '/users/me/calendarList', query: { maxResults: 50 } }],
        parse: wrap('Google Calendar', ([r]) => {
          const calendars = Array.isArray(r.data?.items) ? r.data.items.slice(0, 50).map((c) => ({
            id: c.id ?? null, summary: c.summary ?? null, primary: Boolean(c.primary), accessRole: c.accessRole ?? null,
          })) : [];
          return { calendars, count: calendars.length };
        }),
      },
    },
    health: {
      request: () => ({ path: '/users/me/calendarList', query: { maxResults: 10 } }),
      parse: (d) => ({ calendarsVisible: Array.isArray(d?.items) ? d.items.length : 0 }),
    },
    revocationUrl: 'https://myaccount.google.com/permissions',
  },

  // 27 — Google Drive --------------------------------------------------------
  {
    id: 'google-drive',
    baseUrl: 'https://www.googleapis.com/drive/v3',
    credentialFields: [{ name: 'accessToken', label: 'Google OAuth access token (drive.metadata.readonly)', secret: true }],
    credentialAlternatives: [['accessToken']],
    authHeaders: bearer('accessToken'),
    operations: {
      'files.search': {
        title: 'Search permitted files',
        description: 'Search Drive metadata with a Drive query (default: not trashed).',
        input: actionInput({
          query: S('Drive query, e.g. "name contains \'report\' and trashed = false"', { maxLength: 500 }),
          limit: I(1, 50, 20, 'Files to return'),
        }),
        requests: (p) => [{
          path: '/files',
          query: {
            q: p.query ?? 'trashed = false', pageSize: p.limit ?? 20,
            fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,size,webViewLink,owners(displayName))',
            supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
          },
        }],
        parse: wrap('Google Drive', ([r]) => {
          const files = Array.isArray(r.data?.files) ? r.data.files.slice(0, 50).map((f) => ({
            id: f.id ?? null, name: f.name ?? null, mimeType: f.mimeType ?? null, modifiedTime: f.modifiedTime ?? null,
            size: f.size ?? null, webViewLink: f.webViewLink ?? null, owner: f.owners?.[0]?.displayName ?? null,
          })) : [];
          return { files, count: files.length, nextPageToken: r.data?.nextPageToken ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/about', query: { fields: 'user(displayName,emailAddress)' } }),
      parse: (d) => ({ displayName: d?.user?.displayName ?? null, emailAddress: d?.user?.emailAddress ?? null }),
    },
    revocationUrl: 'https://myaccount.google.com/permissions',
  },

  // 28 — OneDrive ------------------------------------------------------------
  {
    id: 'onedrive',
    baseUrl: 'https://graph.microsoft.com/v1.0',
    credentialFields: [{ name: 'accessToken', label: 'Microsoft Graph delegated access token (Files.Read)', secret: true }],
    credentialAlternatives: [['accessToken']],
    authHeaders: bearer('accessToken'),
    operations: {
      'children.list': {
        title: 'Browse folder contents',
        description: 'List children of a folder (or the root) with name, size, type and modified time.',
        input: actionInput({
          itemId: S('Drive item ID (optional; default is the drive root)', { pattern: '^[A-Za-z0-9!_:-]{1,200}$' }),
          limit: I(1, 100, 50, 'Items per page'),
        }),
        requests: (p) => [{
          path: p.itemId ? `/me/drive/items/${encodeURIComponent(p.itemId)}/children` : '/me/drive/root/children',
          query: { $top: p.limit ?? 50, $select: 'id,name,size,lastModifiedDateTime,folder,file,webUrl' },
        }],
        parse: wrap('OneDrive', ([r]) => {
          const items = Array.isArray(r.data?.value) ? r.data.value.slice(0, 100).map((x) => ({
            id: x.id ?? null, name: x.name ?? null, size: x.size ?? null, isFolder: Boolean(x.folder),
            mimeType: x.file?.mimeType ?? null, lastModifiedDateTime: x.lastModifiedDateTime ?? null, webUrl: x.webUrl ?? null,
          })) : [];
          return { items, count: items.length, nextLink: r.data?.['@odata.nextLink'] ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/me/drive', query: { $select: 'id,driveType,quota' } }),
      parse: (d) => ({ id: d?.id ?? null, driveType: d?.driveType ?? null, quotaTotal: d?.quota?.total ?? null, quotaUsed: d?.quota?.used ?? null }),
    },
    revocationUrl: 'https://myapps.microsoft.com/',
  },

  // 29 — Dropbox -------------------------------------------------------------
  {
    id: 'dropbox',
    baseUrl: 'https://api.dropboxapi.com/2',
    credentialFields: [{ name: 'accessToken', label: 'Dropbox OAuth access token', secret: true }],
    credentialAlternatives: [['accessToken']],
    authHeaders: bearer('accessToken'),
    operations: {
      'folders.list': {
        title: 'List folder contents',
        description: 'List entries of a Dropbox folder (empty path = root) with name, type and path.',
        input: actionInput({
          path: S('Dropbox folder path (default: root "")', { maxLength: 500 }),
          limit: I(1, 200, 100, 'Entries per page'),
        }),
        requests: (p) => [{ method: 'POST', path: '/files/list_folder', body: { path: p.path ?? '', limit: p.limit ?? 100, recursive: false } }],
        parse: wrap('Dropbox', ([r]) => {
          const entries = Array.isArray(r.data?.entries) ? r.data.entries.slice(0, 200).map((e) => ({
            tag: e['.tag'] ?? null, name: e.name ?? null, pathDisplay: e.path_display ?? null, id: e.id ?? null,
          })) : [];
          return { entries, count: entries.length, hasMore: Boolean(r.data?.has_more), cursor: r.data?.cursor ?? null };
        }),
      },
    },
    health: {
      request: () => ({ method: 'POST', path: '/users/get_current_account' }),
      parse: (d) => ({ accountId: d?.account_id ?? null, displayName: d?.name?.display_name ?? null }),
    },
    revocationUrl: 'https://www.dropbox.com/account/connected_apps',
  },

  // 30 — Notion --------------------------------------------------------------
  {
    id: 'notion',
    baseUrl: 'https://api.notion.com/v1',
    headers: { 'Notion-Version': '2025-09-03' },
    credentialFields: [{ name: 'accessToken', label: 'Notion integration token or OAuth access token', secret: true }],
    credentialAlternatives: [['accessToken']],
    authHeaders: bearer('accessToken'),
    operations: {
      search: {
        title: 'Search shared pages',
        description: 'Search pages/data sources the integration can access, by title.',
        input: actionInput({
          query: S('Title search text', { maxLength: 200 }),
          type: S('Object type filter', { enum: ['page', 'data_source'], default: 'page' }),
          limit: I(1, 50, 20, 'Results per page'),
        }),
        requests: (p) => [{ method: 'POST', path: '/search', body: { query: p.query ?? '', page_size: p.limit ?? 20, filter: { property: 'object', value: p.type ?? 'page' } } }],
        parse: wrap('Notion', ([r]) => {
          const notionTitle = (obj) => {
            if (obj?.object === 'data_source') return (obj.title ?? []).map((t) => t.plain_text ?? '').join('') || null;
            for (const v of Object.values(obj?.properties ?? {})) {
              if (v?.type === 'title' && Array.isArray(v.title)) return v.title.map((t) => t.plain_text ?? '').join('');
            }
            return null;
          };
          const results = Array.isArray(r.data?.results) ? r.data.results.slice(0, 50).map((x) => ({
            object: x.object ?? null, id: x.id ?? null, title: notionTitle(x), url: x.url ?? null,
            lastEditedTime: x.last_edited_time ?? null, createdTime: x.created_time ?? null,
            parentType: x.parent?.type ?? null,
          })) : [];
          return { results, count: results.length, hasMore: Boolean(r.data?.has_more), nextCursor: r.data?.next_cursor ?? null };
        }),
      },
      'pages.get': {
        title: 'Read a shared page',
        description: 'Read page properties and plain text, bounded in size.',
        input: actionInput({ pageId: S('Notion page ID (32 hex, with or without dashes)', { pattern: '^[0-9a-fA-F-]{32,36}$' }) }, ['pageId']),
        requests: (p) => [{ path: `/pages/${p.pageId}` }],
        followUp: (primary, p) => [{ path: `/blocks/${p.pageId}/children`, query: { page_size: 50 } }],
        parse: wrap('Notion', ([pageResp], { followUps }) => {
          const page = pageResp.data ?? {};
          const props = {};
          for (const [name, value] of Object.entries(page.properties ?? {}).slice(0, 30)) {
            const t = value?.type;
            const arr = t && Array.isArray(value[t]) ? value[t] : null;
            if (arr) props[name] = arr.map((x) => x?.plain_text ?? '').join('').slice(0, 500);
            else if (value?.number != null) props[name] = value.number;
            else if (value?.url) props[name] = String(value.url).slice(0, 500);
          }
          const blocks = Array.isArray(followUps[0]?.data?.results) ? followUps[0].data.results.slice(0, 50).map((b) => {
            const body = b?.[b?.type] ?? {};
            const text = Array.isArray(body.rich_text) ? body.rich_text.map((t) => t.plain_text ?? '').join('').slice(0, 1000) : '';
            return { id: b.id ?? null, type: b.type ?? null, text };
          }) : [];
          return {
            page: { id: page.id ?? null, url: page.url ?? null, createdTime: page.created_time ?? null, lastEditedTime: page.last_edited_time ?? null, archived: Boolean(page.archived), properties: props },
            blocks, blockText: blocks.map((b) => b.text).filter(Boolean).join('\n').slice(0, 4000),
            hasMoreBlocks: Boolean(followUps[0]?.data?.has_more),
          };
        }),
      },
    },
    health: {
      request: () => ({ path: '/users/me' }),
      parse: (d) => ({ id: d?.id ?? null, name: d?.name ?? null }),
    },
    revocationUrl: 'https://www.notion.so/my-integrations',
  },

  // 31 — Confluence ----------------------------------------------------------
  {
    id: 'confluence',
    baseUrl: (cred) => confluenceBase(cred),
    credentialFields: [
      { name: 'siteUrl', label: 'Atlassian site URL, e.g. https://your-site.atlassian.net', secret: false },
      { name: 'accessToken', label: 'Atlassian 3LO OAuth access token (Bearer)', secret: true, required: false },
      { name: 'email', label: 'Atlassian account email (for API-token Basic auth)', secret: false, required: false },
      { name: 'apiToken', label: 'Atlassian API token (Basic auth)', secret: true, required: false },
    ],
    credentialAlternatives: [['siteUrl', 'accessToken'], ['siteUrl', 'email', 'apiToken']],
    authHeaders: (cred) => (cred.accessToken ? { Authorization: `Bearer ${cred.accessToken}` } : { Authorization: basic(cred.email, cred.apiToken) }),
    operations: {
      'pages.search': {
        title: 'Search pages',
        description: 'Search pages with CQL (default: latest modified pages) and return space/title/link.',
        input: actionInput({
          cql: S('CQL query (default: type = page ORDER BY lastmodified DESC)', { maxLength: 500 }),
          limit: I(1, 50, 20, 'Pages per page'),
        }),
        requests: (p) => [{ path: '/rest/api/content/search', query: { cql: p.cql ?? 'type = page ORDER BY lastmodified DESC', limit: p.limit ?? 20, expand: 'space,version' } }],
        parse: wrap('Confluence', ([r], { cred }) => {
          const site = String(cred.siteUrl ?? '').replace(/\/+$/, '');
          const pages = Array.isArray(r.data?.results) ? r.data.results.slice(0, 50).map((x) => ({
            id: x.id ?? null, title: x.title ?? null, type: x.type ?? null, status: x.status ?? null,
            space: x.space?.name ?? x.space?.key ?? null, version: x.version?.number ?? null,
            webUrl: x._links?.webui ? `${site.replace(/\/wiki$/, '')}/wiki${x._links.webui}` : null,
          })) : [];
          return { pages, count: pages.length, totalSize: r.data?.size ?? null, nextCursor: r.data?._links?.next ?? null };
        }),
      },
      'pages.get': {
        title: 'Summarize a page',
        description: 'Read a page\'s title, space and plain-text excerpt from its storage body (bounded).',
        input: actionInput({
          pageId: S('Confluence page ID (numeric)', { pattern: '^[0-9]{1,30}$' }),
          excerptLimit: I(0, 5000, 1500, 'Plain-text excerpt length'),
        }, ['pageId']),
        requests: (p) => [{ path: `/rest/api/content/${p.pageId}`, query: { expand: 'body.storage,version,space' } }],
        parse: wrap('Confluence', ([r], { cred, params }) => {
          const site = String(cred.siteUrl ?? '').replace(/\/+$/, '').replace(/\/wiki$/, '');
          const page = r.data ?? {};
          const storage = page.body?.storage?.value ?? '';
          const fullText = stripHtml(storage, 200000);
          const excerptLimit = params.excerptLimit ?? 1500;
          return {
            id: page.id ?? null, title: page.title ?? null, space: page.space?.name ?? null, version: page.version?.number ?? null,
            webUrl: page._links?.webui ? `${site}/wiki${page._links.webui}` : null,
            textExcerpt: fullText.slice(0, excerptLimit),
            excerptTruncated: fullText.length > excerptLimit,
          };
        }),
      },
    },
    health: {
      request: () => ({ path: '/rest/api/user/current' }),
      parse: (d) => ({ accountId: d?.accountId ?? null, displayName: d?.displayName ?? null }),
    },
    revocationUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
  },

  // 32 — Sentry --------------------------------------------------------------
  {
    id: 'sentry',
    baseUrl: (cred) => cred.baseUrl ?? 'https://sentry.io',
    credentialFields: [
      { name: 'token', label: 'Sentry auth token (org:read, project:read, event:read)', secret: true },
      { name: 'baseUrl', label: 'Sentry region base URL (optional; default https://sentry.io)', secret: false },
    ],
    credentialAlternatives: [['token']],
    authHeaders: bearer('token'),
    operations: {
      'issues.list': {
        title: 'List unresolved issues',
        description: 'List unresolved issues for a project with level, count, users affected and last seen.',
        input: actionInput({
          organization: S('Sentry organization slug', { pattern: '^[a-z0-9][a-z0-9-]{0,63}$' }),
          project: S('Sentry project slug', { pattern: '^[a-z0-9][a-z0-9-]{0,63}$' }),
          query: S('Sentry search query (default: is:unresolved)', { maxLength: 200 }),
          limit: I(1, 50, 25, 'Issues per page'),
        }, ['organization', 'project']),
        requests: (p) => [{ path: `/api/0/projects/${p.organization}/${p.project}/issues/`, query: { query: p.query ?? 'is:unresolved', statsPeriod: '14d', limit: p.limit ?? 25 } }],
        parse: wrap('Sentry', ([r], { params }) => {
          const issues = Array.isArray(r.data) ? r.data.slice(0, 50).map((i) => ({
            id: i.id ?? null, shortId: i.shortId ?? null, title: i.title ?? null, culprit: i.culprit ?? null,
            status: i.status ?? null, level: i.level ?? null, count: i.count ?? null, userCount: i.userCount ?? null,
            firstSeen: i.firstSeen ?? null, lastSeen: i.lastSeen ?? null, permalink: i.permalink ?? null,
            project: i.project?.slug ?? null,
          })) : [];
          return { organization: params.organization, project: params.project, issues, count: issues.length };
        }),
      },
    },
    health: {
      request: () => ({ path: '/api/0/organizations/' }),
      parse: (d) => ({ organizationsVisible: Array.isArray(d) ? d.length : null, slugs: Array.isArray(d) ? d.slice(0, 10).map((o) => o.slug) : [] }),
    },
    revocationUrl: 'https://sentry.io/settings/account/api/auth-tokens/',
  },

  // 33 — Grafana -------------------------------------------------------------
  {
    id: 'grafana',
    baseUrl: (cred) => cred.baseUrl,
    credentialFields: [
      { name: 'baseUrl', label: 'Grafana stack URL, e.g. https://your-stack.grafana.net', secret: false },
      { name: 'token', label: 'Grafana service account token (Bearer)', secret: true, required: false },
      { name: 'username', label: 'Grafana username (Basic auth)', secret: false, required: false },
      { name: 'password', label: 'Grafana password (Basic auth)', secret: true, required: false },
    ],
    credentialAlternatives: [['baseUrl', 'token'], ['baseUrl', 'username', 'password']],
    authHeaders: (cred) => (cred.token ? { Authorization: `Bearer ${cred.token}` } : { Authorization: basic(cred.username, cred.password) }),
    operations: {
      'dashboards.search': {
        title: 'Search dashboards',
        description: 'Search dashboards by title/tag with folder, URL and tags.',
        input: actionInput({ query: S('Search text', { maxLength: 200 }), limit: I(1, 100, 50, 'Dashboards to return') }),
        requests: (p) => [{ path: '/api/search', query: { type: 'dash-db', limit: p.limit ?? 50, query: p.query ?? '' } }],
        parse: wrap('Grafana', ([r]) => {
          const dashboards = Array.isArray(r.data) ? r.data.slice(0, 100).map((x) => ({
            id: x.id ?? null, uid: x.uid ?? null, title: x.title ?? null, url: x.url ?? null, folderTitle: x.folderTitle ?? null,
            tags: Array.isArray(x.tags) ? x.tags.slice(0, 20) : [], isStarred: Boolean(x.isStarred),
          })) : [];
          return { dashboards, count: dashboards.length };
        }),
      },
    },
    health: {
      request: () => ({ path: '/api/user' }),
      parse: (d) => ({ id: d?.id ?? null, login: d?.login ?? null, orgId: d?.orgId ?? null }),
    },
    revocationUrl: 'https://grafana.com/profile/security',
  },

  // 34 — Datadog -------------------------------------------------------------
  {
    id: 'datadog',
    baseUrl: (cred) => cred.baseUrl ?? 'https://api.datadoghq.com',
    credentialFields: [
      { name: 'apiKey', label: 'Datadog API key', secret: true },
      { name: 'applicationKey', label: 'Datadog Application key', secret: true },
      { name: 'baseUrl', label: 'Datadog site API URL (optional; e.g. https://api.datadoghq.eu)', secret: false },
    ],
    credentialAlternatives: [['apiKey', 'applicationKey']],
    authHeaders: (cred) => ({ 'DD-API-KEY': cred.apiKey, 'DD-APPLICATION-KEY': cred.applicationKey }),
    operations: {
      'monitors.list': {
        title: 'List monitors and status',
        description: 'List monitors with overall state, type, priority and modification time.',
        input: actionInput({ limit: I(1, 100, 20, 'Monitors per page'), page: I(0, 1000, 0, 'Page index') }),
        requests: (p) => [{ path: '/api/v1/monitor', query: { page: p.page ?? 0, page_size: p.limit ?? 20 } }],
        parse: wrap('Datadog', ([r]) => {
          const monitors = Array.isArray(r.data) ? r.data.slice(0, 100).map((m) => ({
            id: m.id ?? null, name: m.name ?? null, type: m.type ?? null, overallState: m.overall_state ?? null,
            priority: m.priority ?? null, created: m.created ?? null, modified: m.modified ?? null,
          })) : [];
          return { monitors, count: monitors.length };
        }),
      },
      'monitors.get': {
        title: 'Show one monitor',
        description: 'Show a selected monitor\'s name, type, overall state and options.',
        input: actionInput({ monitorId: S('Datadog monitor ID', { pattern: '^[0-9]{1,20}$' }) }, ['monitorId']),
        requests: (p) => [{ path: `/api/v1/monitor/${p.monitorId}` }],
        parse: wrap('Datadog', ([r]) => {
          const m = r.data ?? {};
          return { id: m.id ?? null, name: m.name ?? null, type: m.type ?? null, overallState: m.overall_state ?? null, priority: m.priority ?? null, modified: m.modified ?? null, message: typeof m.message === 'string' ? m.message.slice(0, 500) : null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/api/v1/validate' }),
      parse: (d) => ({ valid: Boolean(d?.valid) }),
    },
    revocationUrl: 'https://app.datadoghq.com/organization-settings/api-keys',
  },

  // 35 — Dynatrace -----------------------------------------------------------
  {
    id: 'dynatrace',
    baseUrl: (cred) => cred.baseUrl,
    credentialFields: [
      { name: 'baseUrl', label: 'Dynatrace environment URL, e.g. https://<env>.live.dynatrace.com', secret: false },
      { name: 'apiToken', label: 'Dynatrace API token with problems.read', secret: true },
    ],
    credentialAlternatives: [['baseUrl', 'apiToken']],
    authHeaders: (cred) => ({ Authorization: `Api-Token ${cred.apiToken}` }),
    operations: {
      'problems.list': {
        title: 'List active problems',
        description: 'List open problems with severity, impact and start time (bounded page).',
        input: actionInput({
          pageSize: I(1, 50, 25, 'Problems per page'),
          status: S('Problem status filter', { enum: ['OPEN', 'CLOSED'], default: 'OPEN' }),
          from: S('Start of the timeframe (default now-24h)', { maxLength: 40 }),
        }),
        requests: (p) => [{ path: '/api/v2/problems', query: { from: p.from ?? 'now-24h', pageSize: p.pageSize ?? 25, problemSelector: `status("${p.status ?? 'OPEN'}")` } }],
        parse: wrap('Dynatrace', ([r]) => {
          const problems = Array.isArray(r.data?.problems) ? r.data.problems.slice(0, 50).map((p) => ({
            problemId: p.problemId ?? null, displayId: p.displayId ?? null, title: p.title ?? null, status: p.status ?? null,
            severityLevel: p.severityLevel ?? null, impactLevel: p.impactLevel ?? null,
            startTime: p.startTime ?? null, endTime: p.endTime ?? null,
          })) : [];
          return { problems, count: problems.length, totalCount: r.data?.totalCount ?? null, pageSize: r.data?.pageSize ?? null };
        }),
      },
    },
    health: {
      request: () => ({ path: '/api/v2/problems', query: { from: 'now-1h', pageSize: 1, problemSelector: 'status("OPEN")' } }),
      parse: (d) => ({ problemsEndpointReachable: true, totalCount: d?.totalCount ?? null }),
    },
    revocationUrl: 'https://myaccount.dynatrace.com/platformTokens',
  },
];

export const SAAS_PROVIDER_IDS = SAAS_SPECS.map((s) => s.id);
