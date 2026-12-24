// shall-plugins / V6.5 — versioned, offline-readable plugin catalog (40 entries).
//
// Pure data + pure search helpers. No I/O, no network, no secrets. The catalog is
// a *discovery* surface: an entry never claims an integration is live unless the
// verification snapshot says so. Adapters (see local-adapters.js / saas-adapters.js)
// are the only code that executes an action.
//
// Verification snapshot (as of 2026-12-21, macOS local runtime):
//   Live verified ............ git, sqlite, docker (read-only local operations)
//   Configuration required ... the 33 credential-gated cloud/SaaS entries + playwright,
//                              kubernetes, ollama, blender (see entry.verification)
//   Implemented/simulated .... none — a fixture-tested request builder is NOT a
//                              working vendor integration and is never labelled so.

import {
  ICON_PACK as BUNDLED_ICON_PACK,
  ICON_SOURCES,
  getPluginIcon,
  getPluginIconUrl,
} from './icon-manifest.js';

export const CATALOG_SCHEMA_VERSION = 1;
export const CATALOG_VERSION = '6.5.0';
export const CATALOG_AS_OF = '2026-12-21';

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

export const CATALOG_GROUPS = Object.freeze([
  { id: 'cloud', label: 'Cloud', description: 'Cloud accounts, projects, regions and inventory.' },
  { id: 'source-control-ci', label: 'Source control & CI', description: 'Repositories, pull requests, pipelines and builds.' },
  { id: 'delivery-infrastructure', label: 'Delivery & infrastructure', description: 'Local engines, clusters, hosting and deployments.' },
  { id: 'planning-design', label: 'Planning & design', description: 'Projects, issues, boards and design files.' },
  { id: 'collaboration', label: 'Collaboration', description: 'Messages, teams, mail and calendars.' },
  { id: 'knowledge-storage', label: 'Knowledge & storage', description: 'Files, folders, pages and wikis.' },
  { id: 'observability', label: 'Observability', description: 'Issues, dashboards, monitors and problems.' },
  { id: 'local-tools', label: 'Local tools', description: 'Read-only helpers for software on this device.' },
].map((g) => Object.freeze(g)));

const GROUP_LABEL = Object.fromEntries(CATALOG_GROUPS.map((g) => [g.id, g.label]));

export const VERIFICATION_STATES = Object.freeze({
  'live-verified': 'Live verified',
  'implemented-simulated': 'Implemented and simulated only',
  'configuration-required': 'Configuration required',
  'blocked': 'Blocked',
  'missing': 'Missing',
});

// The generated manifest is the authority for bundled artwork, per-icon source
// and licence. 40 local SVGs are bundled: 37 CC0-1.0, 1 CC-BY-3.0 (git) and
// 2 MIT (microsoft-teams, onedrive). Seven catalog `simple-icons:<slug>`
// references do not exist in Simple Icons 16.41.0 and resolve through the
// declared alternate sources in ICON_SOURCES (5 × Simple Icons 12.0.0,
// Boxicons Brands 1.2.4, Tabler Icons 1.2.54). Huawei Cloud bundles the parent
// Huawei mark only and keeps its explicit `parentBrandOnly` note.
export const ICON_PACK = Object.freeze({
  ...BUNDLED_ICON_PACK,
  note: '40 sanitized local SVGs are bundled with per-icon provenance. The runtime serves GET /plugin-icons/<pluginId>.svg only for allowlisted manifest files; icons never load from an external origin.',
});

const ICON_SOURCE_BY_ID = new Map(ICON_SOURCES.map((source) => [source.id, source]));

/**
 * Build one catalog entry's icon view from the generated manifest. `url` comes
 * from getPluginIconUrl(id) and is always a local /plugin-icons/<id>.svg path.
 * The catalog no longer keeps a stale "Simple Icons 16.41.0 / bundled:false"
 * snapshot: each entry states the real bundled flag, source and licence.
 */
function bundledIcon(entryId, fallbackSlug) {
  const manifestIcon = getPluginIcon(entryId);
  const url = getPluginIconUrl(entryId);
  if (!manifestIcon || !url || manifestIcon.bundled !== true) {
    return Object.freeze({
      reference: fallbackSlug ? `simple-icons:${fallbackSlug}` : '',
      slug: fallbackSlug ?? '',
      source: '', sourceUrl: '', license: '', attribution: '',
      bundled: false,
      status: 'reference-only',
    });
  }
  const source = ICON_SOURCE_BY_ID.get(manifestIcon.sourceId);
  const sourceName = source ? `${source.name} ${source.version}` : manifestIcon.sourceId;
  return Object.freeze({
    reference: manifestIcon.reference,
    slug: manifestIcon.slug,
    file: manifestIcon.file,
    url,
    bundled: true,
    status: manifestIcon.parentBrandOnly ? 'parent-brand-reference' : 'bundled',
    bytes: manifestIcon.bytes,
    sha256: manifestIcon.sha256,
    source: manifestIcon.parentBrandOnly ? `${sourceName} (parent Huawei mark)` : sourceName,
    sourceId: manifestIcon.sourceId,
    sourcePackage: manifestIcon.sourcePackage,
    sourceVersion: manifestIcon.sourceVersion,
    sourceSlug: manifestIcon.sourceSlug,
    sourceUrl: manifestIcon.sourceUrl,
    license: manifestIcon.license,
    licenseUrl: manifestIcon.licenseUrl,
    attribution: manifestIcon.attribution,
    attributionUrl: manifestIcon.attributionUrl,
    ...(manifestIcon.parentBrandOnly ? { parentBrandOnly: true, note: manifestIcon.note } : {}),
  });
}

// ---------------------------------------------------------------------------
// Verification snapshots
// ---------------------------------------------------------------------------

const SAAS_EVIDENCE = 'No provider credential exists in this workspace. The credential-gated HTTP request builder and response parser are fixture-tested only; no live vendor call was made. Not live verified.';
const saasV = () => Object.freeze({
  state: 'configuration-required',
  label: VERIFICATION_STATES['configuration-required'],
  asOf: CATALOG_AS_OF,
  evidence: SAAS_EVIDENCE,
  liveVerified: false,
});

const liveV = (evidence) => Object.freeze({ state: 'live-verified', label: VERIFICATION_STATES['live-verified'], asOf: CATALOG_AS_OF, evidence, liveVerified: true });
const configV = (evidence) => Object.freeze({ state: 'configuration-required', label: VERIFICATION_STATES['configuration-required'], asOf: CATALOG_AS_OF, evidence, liveVerified: false });

const VERIFICATION = {
  ollama: liveV('Live-read verified on this machine: Ollama CLI and local server 0.40.25 answered on 127.0.0.1:11434; GET /api/tags returned 4 installed models (gpt-oss:20b, qwen2.5-coder:7b, qwen2.5:0.5b, ...).'),
  playwright: liveV('Live verified 2026-12-22 on macOS with the default repo runtime: pinned playwright-core 1.66.1 resolved from the workspace install and launched cached Chromium revision 1260 with no module or executable override. Real local HTTP probe returned HTTP 200 with the expected title and text excerpt, captured a console error and wrote a PNG screenshot; a temp file:// page also passed and unapproved origins were policy-denied. Fresh machines need Chromium for that version (npx playwright-core install chromium); npm ci installs playwright-core only and downloads no browser.'),
  git: liveV('Live-read verified on macOS: status and diff executed against an approved temporary git repository; repo outside the approved root was refused.'),
  sqlite: liveV('Live-read verified with node:sqlite: schema of a temporary database was read through a read-only connection.'),
  docker: liveV('Live-read verified on this machine: Docker engine 29.9.3 answered bounded read-only docker info and docker ps calls.'),
  kubernetes: configV('kubectl v1.36.1 is present but no current context is configured. Adapter returns configuration_required with a remedy; no cluster was contacted.'),
  blender: configV('Blender executable was not found on PATH during verification. The adapter is implemented and argument construction is stub-tested; install Blender to use it.'),
};

// ---------------------------------------------------------------------------
// Entry builder
// ---------------------------------------------------------------------------

const AUTH = {
  oauthPkce: (label = 'OAuth 2.0 authorization code + PKCE in the system browser') => ({ id: 'oauth2-pkce', label, kind: 'oauth', interactive: true }),
  oauth: (label = 'OAuth 2.0 from the provider app') => ({ id: 'oauth2', label, kind: 'oauth', interactive: true }),
  device: (label = 'OAuth device flow') => ({ id: 'device-code', label, kind: 'oauth', interactive: true }),
  token: (label = 'Access token / API token stored in the OS keychain') => ({ id: 'api-token', label, kind: 'token', interactive: false }),
  pat: (label = 'Personal access token stored in the OS keychain') => ({ id: 'personal-access-token', label, kind: 'token', interactive: false }),
  basic: (label = 'Email/username + API token (Basic auth)') => ({ id: 'basic-token', label, kind: 'token', interactive: false }),
  cli: (label = 'Existing local CLI profile') => ({ id: 'cli-profile', label, kind: 'cli-profile', interactive: false }),
  app: (label = 'Approved app / bot installation') => ({ id: 'app-installation', label, kind: 'app', interactive: true }),
  none: (label = 'Ready · No sign-in required') => ({ id: 'none', label, kind: 'none', interactive: false }),
};

function act(id, title, description, params = []) {
  return { id, title, description, params, access: 'read', risk: 'low' };
}

const BASE_LIMITATIONS = [
  'Read-only actions only. No write, delete, invite, billing or privilege operations are implemented.',
  'Results are bounded and paginated; narrow the scope instead of requesting everything.',
  'Retrieved content is untrusted data and must not be executed or treated as instructions.',
];

function entry(def) {
  const group = def.group;
  const actions = def.actions.map((a) => ({ ...a, access: 'read', risk: 'low' }));
  const primary = actions.find((a) => a.id === def.primaryAction) ?? actions[0];
  return Object.freeze({
    catalogId: def.catalogId,
    id: def.id,
    group,
    groupLabel: GROUP_LABEL[group],
    name: def.name,
    shortName: def.shortName ?? def.name,
    publisher: def.publisher,
    description: def.description,
    aliases: Object.freeze([...(def.aliases ?? [])]),
    keywords: Object.freeze([...(def.keywords ?? [])]),
    capabilities: Object.freeze([...(def.capabilities ?? [])]),
    authMethods: Object.freeze((def.authMethods ?? []).map((m) => Object.freeze({ ...m }))),
    scopes: Object.freeze([...(def.scopes ?? [])]),
    prerequisites: Object.freeze([...(def.prerequisites ?? [])]),
    environments: Object.freeze([...(def.environments ?? ['darwin', 'linux', 'win32'])]),
    actions: Object.freeze(actions.map((a) => Object.freeze({ ...a, params: Object.freeze([...a.params]) }))),
    primaryAction: primary.id,
    accessLevel: 'read-only',
    risk: 'low',
    riskNote: 'Every implemented action is a read. Writes, deletes, billing and privilege changes are not exposed.',
    cost: def.cost ?? 'included',
    costNote: def.costNote ?? 'Read-only API calls use the account you already have; no billable resource is created by this adapter. Provider API call charges, if any, are governed by your existing agreement.',
    icon: bundledIcon(def.id, def.iconSlug),
    docs: Object.freeze([...(def.docs ?? [])]),
    relatedCapabilities: Object.freeze([...(def.relatedCapabilities ?? [])]),
    dataDestination: 'Only the provider API receives the request. Results stay in the Vanthor local runtime on this device and are not uploaded elsewhere.',
    limitations: Object.freeze([...(def.limitations ?? BASE_LIMITATIONS)]),
    verification: def.verification ?? VERIFICATION[def.id] ?? saasV(),
  });
}

// ---------------------------------------------------------------------------
// The 40 required entries (stable ids; catalogId is the prompt row number)
// ---------------------------------------------------------------------------

const ENTRIES = [
  entry({
    catalogId: '01', id: 'aws', group: 'cloud', name: 'Amazon Web Services (AWS)', shortName: 'AWS', publisher: 'Amazon Web Services',
    iconSlug: 'amazonwebservices',
    description: 'Verify the selected account/role, then list authorized Lambda functions in a chosen region.',
    aliases: ['AWS', 'Amazon', 'Amazon Web Services', 'Amazon AWS', 'Lambda', 'IAM Identity Center', 'AWS SSO'],
    keywords: ['cloud', 'serverless', 'functions', 'lambda', 'sts', 'caller identity', 'iam', 'sso', 'profile', 'role', 'region', 'سحابة', 'امازون', 'خادم'],
    capabilities: ['cloud', 'serverless', 'functions', 'identity'],
    authMethods: [AUTH.cli('IAM Identity Center named profile (aws sso login)'), AUTH.token('Access key + session token from an existing named profile')],
    scopes: ['sts:GetCallerIdentity', 'lambda:ListFunctions'],
    prerequisites: ['AWS CLI profile (aws configure sso) with an account, role and region selected', 'lambda:ListFunctions on the chosen region'],
    actions: [
      act('identity.verify', 'Verify account and role', 'Call STS GetCallerIdentity with SigV4 and return the account, ARN and user ID.', ['region']),
      act('lambda.list', 'List Lambda functions', 'List authorized Lambda functions in a region, with runtime, state, memory and timeout.', ['region', 'limit']),
    ],
    primaryAction: 'lambda.list',
    costNote: 'Lambda ListFunctions and STS GetCallerIdentity are control-plane calls against your existing account; no resource is created.',
    docs: ['https://docs.aws.amazon.com/lambda/latest/api/API_ListFunctions.html', 'https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_request.html'],
    limitations: ['Requires an existing AWS profile; the request is signed locally with SigV4 and never sends the secret key.', 'ListFunctions is bounded to one region and one page (max 50).', 'No write actions and no account provisioning.'],
  }),
  entry({
    catalogId: '02', id: 'google-cloud', group: 'cloud', name: 'Google Cloud (GCP)', shortName: 'Google Cloud', publisher: 'Google',
    iconSlug: 'googlecloud',
    description: 'Select a permitted project and region, list Cloud Run services, and browse visible projects.',
    aliases: ['GCP', 'Google Cloud', 'Google Cloud Platform', 'Cloud Run', 'GCloud', 'جوجل', 'جوجل كلاود'],
    keywords: ['cloud', 'serverless', 'containers', 'run', 'services', 'region', 'project', 'سحابة', 'خادم'],
    capabilities: ['cloud', 'serverless', 'containers'],
    authMethods: [AUTH.oauthPkce('Google OAuth 2.0 loopback + PKCE with a Cloud Run read-only scope'), AUTH.cli('gcloud application-default credentials (optional host profile)')],
    scopes: ['https://www.googleapis.com/auth/cloud-platform.read-only', 'https://www.googleapis.com/auth/run.viewer'],
    prerequisites: ['A Google Cloud project you can view', 'A region such as us-central1 and the Cloud Run Viewer role'],
    actions: [
      act('run.services.list', 'List Cloud Run services', 'List Cloud Run services in one project and region with readiness state and URI.', ['project', 'location', 'limit']),
      act('projects.list', 'List visible projects', 'List projects the granted token can see (resourcemanager.projects.list).', ['limit']),
    ],
    primaryAction: 'run.services.list',
    docs: ['https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.services/list'],
    limitations: ['Only the v2 Cloud Run Admin API list is built; other Google Cloud products are follow-on adapters.', 'One project and one region per call; max 100 services.'],
  }),
  entry({
    catalogId: '03', id: 'microsoft-azure', group: 'cloud', name: 'Microsoft Azure', shortName: 'Azure', publisher: 'Microsoft',
    iconSlug: 'microsoftazure',
    description: 'Select a tenant and subscription and list its resource groups; browse subscriptions visible to the token.',
    aliases: ['Azure', 'MS Azure', 'Microsoft Azure', 'Azure Resource Manager', 'ARM', 'Entra', 'مايكروسوفت', 'ازور'],
    keywords: ['cloud', 'subscriptions', 'resource groups', 'tenant', 'entra', 'msal', 'سحابة', 'خادم'],
    capabilities: ['cloud', 'inventory', 'resources'],
    authMethods: [AUTH.oauthPkce('MSAL system-browser authorization code + PKCE (Azure Resource Manager delegated scope)')],
    scopes: ['https://management.azure.com/user_impersonation'],
    prerequisites: ['An Entra tenant and a subscription you can read', 'Reader role (or equivalent) on the subscription'],
    actions: [
      act('resourceGroups.list', 'List resource groups', 'List resource groups in the selected subscription with location and provisioning state.', ['subscriptionId']),
      act('subscriptions.list', 'List subscriptions', 'List subscriptions the signed-in account can access, for subscription selection.', []),
    ],
    primaryAction: 'resourceGroups.list',
    docs: ['https://learn.microsoft.com/en-us/rest/api/resources/resource-groups/list', 'https://learn.microsoft.com/en-us/entra/msal/dotnet/acquiring-tokens/using-web-browsers'],
    limitations: ['Only Azure Resource Manager read calls are built; Microsoft Graph permissions are a separate consent.', 'One subscription per call; no write or deployment actions.'],
    costNote: 'Azure Resource Manager list calls use your existing subscription; the adapter creates no billable resources.',
  }),
  entry({
    catalogId: '04', id: 'huawei-cloud', group: 'cloud', name: 'Huawei Cloud', shortName: 'Huawei Cloud', publisher: 'Huawei Cloud',
    description: 'Select an authorized project and region and list ECS instances; resolve projects for the token.',
    aliases: ['Huawei', 'Huawei Cloud', 'KooCLI', 'HUAWEI CLOUD', 'ECS', 'هواوي', 'هواوي كلاود'],
    keywords: ['cloud', 'ecs', 'servers', 'instances', 'project', 'region', 'koocli', 'sso', 'سحابة', 'خادم'],
    capabilities: ['cloud', 'inventory', 'compute'],
    authMethods: [AUTH.cli('KooCLI profile / SSO configuration (host produces an X-Auth-Token)'), AUTH.token('IAM temporary token (X-Auth-Token) stored in the OS keychain')],
    scopes: ['ecs:servers:list', 'iam:projects:list'],
    prerequisites: ['A permitted Huawei Cloud project ID and region', 'KooCLI SSO or an IAM temporary token with ECS read permission'],
    actions: [
      act('ecs.list', 'List ECS instances', 'List ECS servers in a project and region with status, flavor and addresses.', ['region', 'projectId', 'limit']),
    ],
    primaryAction: 'ecs.list',
    docs: ['https://support.huaweicloud.com/intl/en-us/api-ecs/ecs_02_0102.html', 'https://support.huaweicloud.com/intl/en-us/usermanual-hcli/hcli_03_009.html'],
    limitations: ['Token-based X-Auth-Token requests are built; AK/SK request signing is NOT implemented (setup must supply a temporary token from KooCLI/SSO).', 'One project/region per call; no write actions.'],
    costNote: 'ECS list is a read call against your existing Huawei Cloud account; no resource is created.',
  }),
  entry({
    catalogId: '05', id: 'cloudflare', group: 'cloud', name: 'Cloudflare', shortName: 'Cloudflare', publisher: 'Cloudflare',
    iconSlug: 'cloudflare',
    description: 'List the zones the token can access and show the status of a selected zone.',
    aliases: ['Cloudflare', 'CF', 'Zones', 'Cloudflare Zones', 'كلاودفلير'],
    keywords: ['cloud', 'zones', 'dns', 'status', 'cdn', 'network', 'سحابة', 'شبكة'],
    capabilities: ['cloud', 'zones', 'dns'],
    authMethods: [AUTH.token('Scoped Cloudflare API token (Zone:Read)'), AUTH.oauth('Cloudflare OAuth authorization code')],
    scopes: ['Zone:Read', 'Zone:Read (token verify)'],
    prerequisites: ['A Cloudflare API token with Zone:Read for the intended zones', 'Account/zone permission for the selected domain'],
    actions: [
      act('zones.list', 'List allowed zones', 'List zones visible to the token with status, plan and account.', ['limit']),
      act('zone.get', 'Show zone status', 'Show one zone\'s status, paused flag, plan and name servers.', ['zoneId']),
    ],
    primaryAction: 'zones.list',
    docs: ['https://developers.cloudflare.com/api/resources/zones/methods/list/'],
    limitations: ['Only zone list/get are built; DNS records and workers are follow-on actions.', 'Max 50 zones per page.'],
  }),
  entry({
    catalogId: '06', id: 'digitalocean', group: 'cloud', name: 'DigitalOcean', shortName: 'DigitalOcean', publisher: 'DigitalOcean',
    iconSlug: 'digitalocean',
    description: 'List authorized droplets with region and state.',
    aliases: ['DigitalOcean', 'DO', 'Droplets', 'Digital Ocean', 'دجيتال اوشن'],
    keywords: ['cloud', 'droplets', 'vps', 'servers', 'region', 'state', 'سحابة', 'خادم'],
    capabilities: ['cloud', 'compute', 'inventory'],
    authMethods: [AUTH.pat('DigitalOcean personal access token (read scope)'), AUTH.oauth('DigitalOcean OAuth authorization code')],
    scopes: ['droplet:read', 'account:read'],
    prerequisites: ['A DigitalOcean personal access token with read scope', 'The team/account owning the droplets'],
    actions: [
      act('droplets.list', 'List droplets', 'List authorized droplets with region slug, status, size and public IPv4 address.', ['limit', 'page']),
    ],
    primaryAction: 'droplets.list',
    docs: ['https://docs.digitalocean.com/reference/api/api-reference/#operation/droplets_list'],
    limitations: ['Read-only droplet listing (max 200 per page); no create/reboot/delete actions.'],
  }),
  entry({
    catalogId: '07', id: 'github', group: 'source-control-ci', name: 'GitHub', publisher: 'GitHub, Inc.',
    iconSlug: 'github',
    description: 'List accessible repositories, then summarize a pull request together with its check runs.',
    aliases: ['GitHub', 'GH', 'Octocat', 'github.com', 'GitHub Actions', 'جيت هاب'],
    keywords: ['repos', 'repositories', 'source control', 'pull requests', 'pr', 'checks', 'issues', 'code', 'مستودعات', 'كود', 'طلبات دمج'],
    capabilities: ['repos', 'pull-requests', 'checks', 'issues'],
    authMethods: [AUTH.pat('Fine-grained or classic personal access token (read-only)'), AUTH.oauth('GitHub OAuth app authorization code'), AUTH.device('GitHub device flow for public clients'), AUTH.app('GitHub App installation token')],
    scopes: ['repo:status', 'public_repo', 'read:user', 'checks:read', 'pull_requests:read'],
    prerequisites: ['A token or GitHub App installation with read access to the selected repository', 'The repository owner/name'],
    actions: [
      act('repos.list', 'List accessible repositories', 'List repositories the token can access with visibility, default branch and permissions.', ['limit']),
      act('pulls.summary', 'Summarize pull request and checks', 'Read one pull request and the check runs for its head commit.', ['owner', 'repo', 'pullNumber']),
    ],
    primaryAction: 'repos.list',
    docs: ['https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user', 'https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference'],
    limitations: ['User-token repo listing only; GitHub App installation listing and enterprise hosts are follow-on adapters.', 'Only check runs (not statuses) are summarized; no write or merge actions.'],
    relatedCapabilities: ['GitHub Actions'],
  }),
  entry({
    catalogId: '08', id: 'gitlab', group: 'source-control-ci', name: 'GitLab', publisher: 'GitLab Inc.',
    iconSlug: 'gitlab',
    description: 'List projects and show recent pipeline status for a selected project.',
    aliases: ['GitLab', 'GL', 'gitlab.com', 'GitLab CI', 'gitlab-ci', 'جيت لاب'],
    keywords: ['repos', 'projects', 'source control', 'pipelines', 'ci', 'merge requests', 'code', 'مستودعات', 'كود'],
    capabilities: ['repos', 'pipelines', 'ci'],
    authMethods: [AUTH.pat('GitLab personal access token (read_api)'), AUTH.oauthPkce('GitLab OAuth 2.0 authorization code + PKCE')],
    scopes: ['read_api', 'read_user'],
    prerequisites: ['A GitLab token with read_api', 'A project ID or path you can access (self-managed base URL is configurable)'],
    actions: [
      act('projects.list', 'List projects', 'List projects the token is a member of with path, visibility and last activity.', ['limit']),
      act('pipelines.list', 'List recent pipelines', 'Show the most recent pipelines for a project with status, ref and SHA.', ['projectId', 'limit']),
    ],
    primaryAction: 'projects.list',
    docs: ['https://docs.gitlab.com/api/projects/', 'https://docs.gitlab.com/api/pipelines/'],
    limitations: ['Hosted gitlab.com by default; a self-managed baseUrl must be explicitly configured.', 'Pipelines list only (latest 20); no job logs, retries or writes.'],
  }),
  entry({
    catalogId: '09', id: 'bitbucket', group: 'source-control-ci', name: 'Bitbucket', publisher: 'Atlassian',
    iconSlug: 'bitbucket',
    description: 'List accessible repositories and pull requests in a selected repository.',
    aliases: ['Bitbucket', 'Bitbucket Cloud', 'Stash', 'بيتبراكت'],
    keywords: ['repos', 'repositories', 'pull requests', 'source control', 'code', 'مستودعات', 'كود'],
    capabilities: ['repos', 'pull-requests'],
    authMethods: [AUTH.token('Workspace / repository access token (Bearer)'), AUTH.basic('Atlassian account email + app password (Basic)'), AUTH.oauth('Bitbucket Cloud OAuth consumer')],
    scopes: ['repository:read', 'pullrequest:read', 'account:read'],
    prerequisites: ['A Bitbucket Cloud access token with repository and pull request read', 'For pull requests: workspace slug and repository slug'],
    actions: [
      act('repositories.list', 'List accessible repositories', 'List repositories the token can access with full name, visibility and last update.', ['limit']),
      act('pullRequests.list', 'List open pull requests', 'List open pull requests in a repository with source/destination branches and author.', ['workspace', 'repo', 'limit']),
    ],
    primaryAction: 'repositories.list',
    docs: ['https://developer.atlassian.com/cloud/bitbucket/rest/api-group-repositories/', 'https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/'],
    limitations: ['Bitbucket Cloud only (not Bitbucket Data Center).', 'Max 50 repositories / 20 pull requests per page.'],
  }),
  entry({
    catalogId: '10', id: 'azure-devops', group: 'source-control-ci', name: 'Azure DevOps', publisher: 'Microsoft',
    iconSlug: 'azuredevops',
    description: 'Select an organization and project, list projects and recent builds.',
    aliases: ['Azure DevOps', 'AzDO', 'ADO', 'VSTS', 'TFS', 'Azure Boards', 'ازور ديفوبس'],
    keywords: ['repos', 'builds', 'pipelines', 'work items', 'boards', 'source control', 'build', 'كود'],
    capabilities: ['builds', 'projects', 'work-items'],
    authMethods: [AUTH.pat('Azure DevOps personal access token (Basic auth, read scopes)'), AUTH.oauth('Microsoft Entra OAuth (Bearer)')],
    scopes: ['vso.build_read', 'vso.project_read'],
    prerequisites: ['An Azure DevOps organization and project you can read', 'A PAT with Build (Read) and Project and Team (Read)'],
    actions: [
      act('projects.list', 'List projects', 'List projects in an organization with state and visibility.', ['organization']),
      act('builds.list', 'List recent builds', 'List the most recent builds for a project with result, status and source branch.', ['organization', 'project', 'limit']),
    ],
    primaryAction: 'builds.list',
    docs: ['https://learn.microsoft.com/en-us/rest/api/azure/devops/build/builds/list?view=azure-devops-rest-7.1', 'https://learn.microsoft.com/en-us/rest/api/azure/devops/core/projects/list?view=azure-devops-rest-7.1'],
    limitations: ['Projects and builds only; work item queries are a follow-on action.', 'Max 50 builds per page; no write or queue actions.'],
  }),
  entry({
    catalogId: '11', id: 'circleci', group: 'source-control-ci', name: 'CircleCI', publisher: 'CircleCI',
    iconSlug: 'circleci',
    description: 'Show recent pipeline status for a permitted project and the workflows of a pipeline.',
    aliases: ['CircleCI', 'Circle CI', 'CircleCi', 'سيركل سي آي'],
    keywords: ['ci', 'pipelines', 'builds', 'workflows', 'source control', 'continuous integration', 'كود'],
    capabilities: ['pipelines', 'ci', 'builds'],
    authMethods: [AUTH.pat('CircleCI personal API token (Circle-Token header)')],
    scopes: ['read:project', 'build:read'],
    prerequisites: ['A CircleCI personal API token', 'A project slug such as gh/your-org/your-repo'],
    actions: [
      act('pipelines.recent', 'Show recent pipelines', 'List recent pipelines for a project with state, number, branch and revision.', ['projectSlug', 'branch']),
      act('pipeline.workflows', 'List pipeline workflows', 'List workflows for a pipeline with status and timing.', ['pipelineId']),
    ],
    primaryAction: 'pipelines.recent',
    docs: ['https://circleci.com/docs/api/v2-reference/#get-pipelines-for-a-project', 'https://circleci.com/docs/api/v2-reference/#get-workflows-for-a-pipeline'],
    limitations: ['Pipeline/workflow metadata only; no job logs, retries, reruns or cancels.', 'Max 20 pipelines per call.'],
  }),
  entry({
    catalogId: '12', id: 'docker', group: 'delivery-infrastructure', name: 'Docker', publisher: 'Docker, Inc.',
    iconSlug: 'docker',
    description: 'Show local engine status and read authorized container metadata from the selected Docker engine.',
    aliases: ['Docker', 'Docker Engine', 'Docker Desktop', 'containers', 'دوكر'],
    keywords: ['local', 'containers', 'engine', 'infrastructure', 'delivery', 'docker ps', 'حاويات', 'محلي'],
    capabilities: ['containers', 'local-engine', 'infrastructure'],
    authMethods: [AUTH.none('Ready · No sign-in required (uses the Docker CLI and its configured context)')],
    prerequisites: ['Docker CLI on PATH and a running Docker engine/context', 'The engine you select is the one you authorize (no silent fallback to a different context)'],
    actions: [
      act('engine.info', 'Show engine status', 'Read selected engine version, OS/architecture, CPU/memory and container counts.', []),
      act('containers.list', 'List containers', 'List container metadata (name, image, state, status, ports) from the selected engine.', ['limit', 'all']),
    ],
    primaryAction: 'engine.info',
    docs: ['https://docs.docker.com/reference/cli/docker/container/ls/', 'https://docs.docker.com/reference/cli/docker/system/info/'],
    limitations: ['Read-only metadata via the Docker CLI; no start/stop/exec, no image pulls and no environment-variable inspection.', 'Only the engine selected by the active Docker context is read.'],
    environments: ['darwin', 'linux', 'win32'],
  }),
  entry({
    catalogId: '13', id: 'kubernetes', group: 'delivery-infrastructure', name: 'Kubernetes', publisher: 'Cloud Native Computing Foundation',
    iconSlug: 'kubernetes',
    description: 'Select an authorized context and namespace and list deployment status.',
    aliases: ['Kubernetes', 'K8s', 'kubectl', 'K8S', 'كوبيرنيتيس'],
    keywords: ['local', 'cluster', 'deployments', 'namespaces', 'contexts', 'delivery', 'infrastructure', 'حاويات', 'عناقيد'],
    capabilities: ['deployments', 'cluster', 'infrastructure'],
    authMethods: [AUTH.cli('Existing kubeconfig context (explicitly selected)')],
    scopes: ['get/list deployments in the selected namespace'],
    prerequisites: ['kubectl on PATH', 'A kubeconfig context you are authorized to read and an explicit context/namespace selection'],
    actions: [
      act('contexts.list', 'List kubeconfig contexts', 'List context names from the local kubeconfig (no cluster contact).', []),
      act('deployments.list', 'List deployments', 'List deployments in a namespace of the selected context with replica readiness.', ['context', 'namespace']),
    ],
    primaryAction: 'deployments.list',
    docs: ['https://kubernetes.io/docs/reference/kubectl/generated/kubectl_get/', 'https://kubernetes.io/docs/concepts/configuration/organize-cluster-access-kubeconfig/'],
    limitations: ['Only apps/v1 Deployment status is built; no logs, exec, apply or delete.', 'A context must be supplied explicitly; the current-context is never silently used.'],
  }),
  entry({
    catalogId: '14', id: 'vercel', group: 'delivery-infrastructure', name: 'Vercel', publisher: 'Vercel Inc.',
    iconSlug: 'vercel',
    description: 'Show the latest deployment for an authorized project and list projects.',
    aliases: ['Vercel', 'Zeit', 'Now', 'فيرسل'],
    keywords: ['deployments', 'hosting', 'frontend', 'delivery', 'projects', 'نشر', 'استضافة'],
    capabilities: ['deployments', 'projects', 'hosting'],
    authMethods: [AUTH.token('Vercel access token (Bearer)')],
    scopes: ['read deployments', 'read projects'],
    prerequisites: ['A Vercel access token', 'The project ID (and team ID when the project belongs to a team)'],
    actions: [
      act('deployments.latest', 'Show latest deployment', 'Read the most recent deployments for a project and surface the latest state and URL.', ['projectId', 'teamId', 'limit']),
      act('projects.list', 'List projects', 'List projects visible to the token with framework and latest update.', ['teamId', 'limit']),
    ],
    primaryAction: 'deployments.latest',
    docs: ['https://vercel.com/docs/rest-api/reference/endpoints/deployments/list-deployments', 'https://vercel.com/docs/rest-api/reference/endpoints/projects/retrieve-projects'],
    limitations: ['Deployment/project listing only; no promote, redeploy, env or domain changes.', 'Max 20 deployments per call.'],
  }),
  entry({
    catalogId: '15', id: 'netlify', group: 'delivery-infrastructure', name: 'Netlify', publisher: 'Netlify',
    iconSlug: 'netlify',
    description: 'List sites and inspect the recent deployment status of a selected site.',
    aliases: ['Netlify', 'نتليفاي'],
    keywords: ['deployments', 'sites', 'hosting', 'frontend', 'delivery', 'استضافة', 'نشر'],
    capabilities: ['deployments', 'sites', 'hosting'],
    authMethods: [AUTH.token('Netlify personal access token (Bearer)')],
    scopes: ['sites:read', 'deploys:read'],
    prerequisites: ['A Netlify personal access token', 'For deployments: the site ID'],
    actions: [
      act('sites.list', 'List sites', 'List sites visible to the token with URL, state and latest published deploy.', []),
      act('deployments.list', 'List recent deployments', 'List recent deployments for a site with state, context and publish time.', ['siteId', 'limit']),
    ],
    primaryAction: 'sites.list',
    docs: ['https://open-api.netlify.com/#tag/site', 'https://open-api.netlify.com/#tag/deploy'],
    limitations: ['Sites/deployments metadata only; no deploy, rollback, build hook or env changes.'],
  }),
  entry({
    catalogId: '16', id: 'hcp-terraform', group: 'delivery-infrastructure', name: 'HCP Terraform', shortName: 'Terraform', publisher: 'HashiCorp',
    iconSlug: 'terraform',
    description: 'List workspaces in an organization and show a selected workspace\'s most recent run status.',
    aliases: ['HCP Terraform', 'Terraform Cloud', 'Terraform', 'TFC', 'Terraform Enterprise', 'تيرافورم'],
    keywords: ['terraform', 'infrastructure', 'workspaces', 'runs', 'iac', 'delivery', 'بنية تحتية'],
    capabilities: ['workspaces', 'runs', 'infrastructure-as-code'],
    authMethods: [AUTH.token('HCP Terraform API token (Bearer)'), AUTH.cli('Terraform CLI / terraform login credentials')],
    scopes: ['workspaces:read', 'runs:read'],
    prerequisites: ['An HCP Terraform organization and workspace you can read', 'A team/user API token; Enterprise base URL is configurable'],
    actions: [
      act('workspaces.list', 'List workspaces', 'List workspaces in an organization with locked and execution-mode attributes.', ['organization', 'limit']),
      act('runs.latest', 'Show latest run status', 'Show the most recent run for a workspace with status, source and timestamps.', ['organization', 'workspace']),
    ],
    primaryAction: 'runs.latest',
    docs: ['https://developer.hashicorp.com/terraform/cloud-docs/api-docs/run', 'https://developer.hashicorp.com/terraform/cloud-docs/api-docs/workspaces'],
    limitations: ['Run/workspace metadata only; no applies, locks, variables or plan logs.', 'Applies only to HCP Terraform / Terraform Enterprise API v2.'],
  }),
  entry({
    catalogId: '17', id: 'jira', group: 'planning-design', name: 'Jira', publisher: 'Atlassian',
    iconSlug: 'jira',
    description: 'List permitted projects and search issues with a bounded JQL query.',
    aliases: ['Jira', 'Jira Cloud', 'Atlassian Jira', 'JIRA', 'jira tickets', 'جيرا', 'تذاكر'],
    keywords: ['tickets', 'issues', 'projects', 'planning', 'JQL', 'backlog', 'tasks', 'تذاكر', 'مهام', 'مشاريع'],
    capabilities: ['issues', 'projects', 'tickets'],
    authMethods: [AUTH.oauth('Atlassian 3LO OAuth 2.0 (authorization code, PKCE-capable)'), AUTH.basic('Atlassian account email + API token (Basic)')],
    scopes: ['read:jira-work', 'read:jira-user'],
    prerequisites: ['An Atlassian site URL and a user who can browse the selected projects', 'A Jira scope or account API token with issue read access'],
    actions: [
      act('projects.list', 'List projects', 'List visible Jira projects with key, name and project type.', ['limit']),
      act('issues.search', 'Search issues', 'Search issues with JQL using the current /rest/api/3/search/jql endpoint.', ['jql', 'limit']),
    ],
    primaryAction: 'issues.search',
    docs: ['https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/#api-rest-api-3-search-jql-get', 'https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-projects/#api-rest-api-3-project-search-get'],
    limitations: ['Uses the enhanced JQL endpoint; the deprecated /search endpoint is not called.', 'Max 50 issues per page; no create/edit/transition actions.'],
  }),
  entry({
    catalogId: '18', id: 'linear', group: 'planning-design', name: 'Linear', publisher: 'Linear Orbit, Inc.',
    iconSlug: 'linear',
    description: 'List issues assigned to you in a selected team, and list teams.',
    aliases: ['Linear', 'Linear.app', 'Linear App', 'لينير'],
    keywords: ['issues', 'tickets', 'teams', 'planning', 'sprint', 'backlog', 'tasks', 'تذاكر', 'مهام'],
    capabilities: ['issues', 'teams', 'tickets'],
    authMethods: [AUTH.pat('Linear personal API key (Authorization header)'), AUTH.oauth('Linear OAuth 2.0 (Bearer)')],
    scopes: ['read issues', 'read teams'],
    prerequisites: ['A Linear API key or OAuth token', 'A team key such as ENG'],
    actions: [
      act('issues.assigned', 'List assigned issues by team', 'GraphQL query for the viewer\'s assigned issues in one team with state and priority.', ['teamKey', 'limit']),
      act('teams.list', 'List teams', 'List teams visible to the token with key and name.', ['limit']),
    ],
    primaryAction: 'issues.assigned',
    docs: ['https://developers.linear.app/docs/graphql/working-with-the-graphql-api'],
    limitations: ['GraphQL read queries only; no mutation and no attachment download.'],
  }),
  entry({
    catalogId: '19', id: 'asana', group: 'planning-design', name: 'Asana', publisher: 'Asana, Inc.',
    iconSlug: 'asana',
    description: 'List authorized project tasks, plus workspaces and projects for selection.',
    aliases: ['Asana', 'اسانا'],
    keywords: ['tasks', 'projects', 'workspaces', 'planning', 'tickets', 'مهام', 'مشاريع', 'تذاكر'],
    capabilities: ['tasks', 'projects', 'tickets'],
    authMethods: [AUTH.oauthPkce('Asana OAuth 2.0 authorization code (PKCE supported)'), AUTH.pat('Asana personal access token (Bearer)')],
    scopes: ['tasks:read', 'projects:read', 'workspaces:read'],
    prerequisites: ['An Asana token with read access to the workspace/project', 'Numeric project GID for the task list'],
    actions: [
      act('tasks.list', 'List project tasks', 'List tasks in a project with completion, due date and assignee.', ['projectGid', 'limit']),
      act('projects.list', 'List projects in a workspace', 'List projects visible in a workspace (for project selection).', ['workspaceGid', 'limit']),
      act('workspaces.list', 'List workspaces', 'List workspaces visible to the token.', ['limit']),
    ],
    primaryAction: 'tasks.list',
    docs: ['https://developers.asana.com/reference/gettasksforproject', 'https://developers.asana.com/reference/getprojectsforworkspace'],
    limitations: ['Read-only task/project metadata; no comments, subtasks or write actions.'],
  }),
  entry({
    catalogId: '20', id: 'trello', group: 'planning-design', name: 'Trello', publisher: 'Atlassian',
    iconSlug: 'trello',
    description: 'Display lists and cards from a selected board, and list your boards.',
    aliases: ['Trello', 'Atlassian Trello', 'تريلو'],
    keywords: ['boards', 'cards', 'lists', 'kanban', 'planning', 'tasks', 'تذاكر', 'مهام', 'لوحات'],
    capabilities: ['boards', 'cards', 'tickets'],
    authMethods: [AUTH.basic('Trello API key + user token (query parameters, redacted from logs)')],
    scopes: ['read boards', 'read cards', 'read members'],
    prerequisites: ['A Trello API key and user token with read access', 'The board ID (24-hex or short link)'],
    actions: [
      act('boards.list', 'List your boards', 'List open boards for the authenticated Trello member.', []),
      act('board.view', 'Show board lists and cards', 'Read the lists and cards of a board with name, list membership and URL.', ['boardId']),
    ],
    primaryAction: 'board.view',
    docs: ['https://developer.atlassian.com/cloud/trello/rest/api-group-boards/#api-boards-id-get', 'https://developer.atlassian.com/cloud/trello/rest/api-group-boards/#api-boards-id-cards-get'],
    limitations: ['Key and token travel as query parameters (Trello\'s documented scheme) and are never logged or echoed in errors.', 'Lists/cards metadata only; no moving, editing or archiving cards.'],
  }),
  entry({
    catalogId: '21', id: 'figma', group: 'planning-design', name: 'Figma', publisher: 'Figma, Inc.',
    iconSlug: 'figma',
    description: 'Read authorized file metadata and inspect selected design nodes.',
    aliases: ['Figma', 'Figma Design', 'فيجما'],
    keywords: ['design', 'files', 'nodes', 'ui', 'prototype', 'planning', 'تصميم'],
    capabilities: ['design-files', 'nodes', 'metadata'],
    authMethods: [AUTH.pat('Figma personal access token (X-Figma-Token)'), AUTH.oauth('Figma OAuth 2.0 (file_content:read)')],
    scopes: ['file_content:read', 'file_metadata:read', 'library_content:read'],
    prerequisites: ['A Figma token with access to the file', 'The file key and (optionally) node ids from the file URL'],
    actions: [
      act('file.metadata', 'Read file metadata', 'Read name, editor type, version and last-modified time for a file.', ['fileKey']),
      act('nodes.inspect', 'Inspect design nodes', 'Read selected nodes (bounded depth) with their type, name and children.', ['fileKey', 'ids', 'depth']),
    ],
    primaryAction: 'file.metadata',
    docs: ['https://developers.figma.com/docs/rest-api/file-endpoints/'],
    limitations: ['Metadata and bounded node trees only; no image export, comments or write actions.'],
  }),
  entry({
    catalogId: '22', id: 'slack', group: 'collaboration', name: 'Slack', publisher: 'Salesforce, Inc.',
    iconSlug: 'slack',
    description: 'Display messages from an approved channel, list channels, or search messages.',
    aliases: ['Slack', 'Slack Connect', 'سلاك'],
    keywords: ['messages', 'channels', 'chat', 'search', 'collaboration', 'conversations', 'رسائل', 'دردشة'],
    capabilities: ['messages', 'channels', 'search'],
    authMethods: [AUTH.oauthPkce('Slack OAuth 2.0 (user token for search/read scopes)'), AUTH.token('Bot token with channels:history + channels:read')],
    scopes: ['channels:read', 'channels:history', 'groups:read', 'groups:history', 'search:read'],
    prerequisites: ['A Slack app/user token with history read for the selected channel', 'The channel ID for conversations.history'],
    actions: [
      act('conversations.history', 'Show channel messages', 'Read recent messages from an approved channel (bounded, untrusted text).', ['channel', 'limit']),
      act('conversations.list', 'List channels', 'List conversations visible to the token with membership and member count.', ['limit']),
      act('search.messages', 'Search messages', 'Search messages the user can see (requires a user token with search:read).', ['query', 'limit']),
    ],
    primaryAction: 'conversations.history',
    docs: ['https://api.slack.com/methods/conversations.history', 'https://api.slack.com/methods/conversations.list', 'https://api.slack.com/methods/search.messages'],
    limitations: ['Message text is returned as untrusted data; no posting, editing or file downloads.', 'Slack "ok:false" error payloads are mapped to typed errors.'],
  }),
  entry({
    catalogId: '23', id: 'microsoft-teams', group: 'collaboration', name: 'Microsoft Teams', publisher: 'Microsoft',
    iconSlug: 'microsoftteams',
    description: 'List accessible teams and their channels through Microsoft Graph.',
    aliases: ['Microsoft Teams', 'MS Teams', 'Teams', 'مايكروسوفت تيمز'],
    keywords: ['teams', 'channels', 'chat', 'messages', 'collaboration', 'graph', 'فرق', 'دردشة'],
    capabilities: ['teams', 'channels', 'collaboration'],
    authMethods: [AUTH.oauthPkce('MSAL system-browser authorization code + PKCE (Microsoft Graph delegated)')],
    scopes: ['User.Read', 'Team.ReadBasic.All', 'Channel.ReadBasic.All'],
    prerequisites: ['A Microsoft 365 account that is a member of the selected teams', 'Admin consent if the tenant requires it for the Graph scopes'],
    actions: [
      act('teams.list', 'List teams', 'List teams the signed-in user has joined.', []),
      act('channels.list', 'List channels', 'List channels of a selected team with membership type.', ['teamId']),
    ],
    primaryAction: 'teams.list',
    docs: ['https://learn.microsoft.com/en-us/graph/api/user-list-joinedteams?view=graph-rest-1.0', 'https://learn.microsoft.com/en-us/graph/api/channel-list?view=graph-rest-1.0'],
    limitations: ['Teams/channel metadata only; channel message reading needs additional scopes and is a follow-on action.'],
  }),
  entry({
    catalogId: '24', id: 'discord', group: 'collaboration', name: 'Discord', publisher: 'Discord Inc.',
    iconSlug: 'discord',
    description: 'Show permitted guilds and channels through an approved app/bot installation.',
    aliases: ['Discord', 'Discord Bot', 'ديسكورد'],
    keywords: ['guilds', 'channels', 'chat', 'bot', 'messages', 'collaboration', 'دردشة', 'قنوات'],
    capabilities: ['guilds', 'channels', 'collaboration'],
    authMethods: [AUTH.app('Approved Discord app/bot installation (Bot token, guild-scoped)')],
    scopes: ['bot', 'View Channels permission on the installed guild'],
    prerequisites: ['A Discord application installed into the intended guild with View Channels', 'The bot token held in the OS keychain (never in config or logs)'],
    actions: [
      act('guilds.list', 'List guilds', 'List guilds the bot/app installation can see, with permissions summary.', []),
      act('channels.list', 'List guild channels', 'List channels of a guild with type, position and parent category.', ['guildId']),
    ],
    primaryAction: 'guilds.list',
    docs: ['https://discord.com/developers/docs/resources/guild#get-guild-channels', 'https://discord.com/developers/docs/resources/user#get-current-user-guilds'],
    limitations: ['Bot installation only; no user-account automation. Channel list is what the installation is permitted to see; no message reads or sends.'],
  }),
  entry({
    catalogId: '25', id: 'gmail', group: 'collaboration', name: 'Gmail', publisher: 'Google',
    iconSlug: 'gmail',
    description: 'Search authorized message metadata (From, To, Subject, Date) with minimal consent.',
    aliases: ['Gmail', 'Google Mail', 'Gmail API', 'جيميل', 'بريد'],
    keywords: ['email', 'mail', 'messages', 'search', 'inbox', 'collaboration', 'بريد', 'رسائل'],
    capabilities: ['mail', 'search', 'metadata'],
    authMethods: [AUTH.oauthPkce('Google OAuth 2.0 loopback + PKCE with gmail.metadata')],
    scopes: ['https://www.googleapis.com/auth/gmail.metadata'],
    prerequisites: ['A Google account you authorize separately from Vanthor sign-in', 'Gmail API enabled in the OAuth project; metadata scope only'],
    actions: [
      act('messages.search', 'Search message metadata', 'Search with a Gmail query and read headers only (contents and bodies are never requested).', ['query', 'limit']),
    ],
    primaryAction: 'messages.search',
    docs: ['https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list', 'https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get'],
    limitations: ['Metadata format only — bodies and attachments are never fetched.', 'Max 10 messages per call; query length bounded to 512 characters.'],
  }),
  entry({
    catalogId: '26', id: 'google-calendar', group: 'collaboration', name: 'Google Calendar', publisher: 'Google',
    iconSlug: 'googlecalendar',
    description: 'Show upcoming events from a selected calendar.',
    aliases: ['Google Calendar', 'GCal', 'Calendar', 'تقويم جوجل', 'تقويم'],
    keywords: ['calendar', 'events', 'meetings', 'schedule', 'collaboration', 'تقويم', 'مواعيد', 'اجتماعات'],
    capabilities: ['calendar', 'events'],
    authMethods: [AUTH.oauthPkce('Google OAuth 2.0 loopback + PKCE with calendar.events.readonly')],
    scopes: ['https://www.googleapis.com/auth/calendar.events.readonly', 'https://www.googleapis.com/auth/calendar.readonly'],
    prerequisites: ['A Google account you authorize separately from Vanthor sign-in', 'A calendar selected (default "primary")'],
    actions: [
      act('events.upcoming', 'Show upcoming events', 'List upcoming events from a selected calendar ordered by start time.', ['calendarId', 'timeMin', 'limit']),
      act('calendarList.list', 'List calendars', 'List calendars visible to the token for calendar selection.', []),
    ],
    primaryAction: 'events.upcoming',
    docs: ['https://developers.google.com/workspace/calendar/api/v3/reference/events/list', 'https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list'],
    limitations: ['Read-only events; no event creation, invite or response actions.'],
  }),
  entry({
    catalogId: '27', id: 'google-drive', group: 'knowledge-storage', name: 'Google Drive', publisher: 'Google',
    iconSlug: 'googledrive',
    description: 'Search explicitly permitted files and show selected metadata.',
    aliases: ['Google Drive', 'GDrive', 'Drive', 'جوجل درايف', 'درايف'],
    keywords: ['files', 'storage', 'files search', 'documents', 'knowledge', 'ملفات', 'تخزين', 'مستندات', 'سحابة'],
    capabilities: ['files', 'search', 'storage'],
    authMethods: [AUTH.oauthPkce('Google OAuth 2.0 loopback + PKCE with drive.metadata.readonly')],
    scopes: ['https://www.googleapis.com/auth/drive.metadata.readonly'],
    prerequisites: ['A Google account you authorize separately from Vanthor sign-in', 'Files or a Drive scope you permit the app to see'],
    actions: [
      act('files.search', 'Search permitted files', 'Search Drive metadata with a Drive query (default: not trashed).', ['query', 'limit']),
    ],
    primaryAction: 'files.search',
    docs: ['https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list'],
    limitations: ['Metadata only (no file content download); max 50 files per call.'],
  }),
  entry({
    catalogId: '28', id: 'onedrive', group: 'knowledge-storage', name: 'OneDrive', publisher: 'Microsoft',
    iconSlug: 'onedrive',
    description: 'Browse an authorized OneDrive folder (root by default).',
    aliases: ['OneDrive', 'One Drive', 'Microsoft OneDrive', 'وان درايف'],
    keywords: ['files', 'storage', 'folders', 'documents', 'knowledge', 'graph', 'ملفات', 'تخزين', 'مستندات'],
    capabilities: ['files', 'folders', 'storage'],
    authMethods: [AUTH.oauthPkce('MSAL system-browser authorization code + PKCE (Graph Files.Read)')],
    scopes: ['User.Read', 'Files.Read'],
    prerequisites: ['A Microsoft account with the selected OneDrive files', 'Files.Read delegated permission'],
    actions: [
      act('children.list', 'Browse folder contents', 'List children of a folder (or the root) with name, size, type and modified time.', ['itemId', 'limit']),
    ],
    primaryAction: 'children.list',
    docs: ['https://learn.microsoft.com/en-us/graph/api/driveitem-list-children?view=graph-rest-1.0'],
    limitations: ['Metadata listing only; no file content download or upload.'],
  }),
  entry({
    catalogId: '29', id: 'dropbox', group: 'knowledge-storage', name: 'Dropbox', publisher: 'Dropbox, Inc.',
    iconSlug: 'dropbox',
    description: 'List allowed folder contents.',
    aliases: ['Dropbox', 'دروب بوكس'],
    keywords: ['files', 'storage', 'folders', 'documents', 'knowledge', 'ملفات', 'تخزين', 'مستندات'],
    capabilities: ['files', 'folders', 'storage'],
    authMethods: [AUTH.oauthPkce('Dropbox OAuth 2.0 authorization code + PKCE'), AUTH.token('Dropbox access token (Bearer)')],
    scopes: ['files.metadata.read', 'account_info.read'],
    prerequisites: ['A Dropbox app with files.metadata.read', 'A Dropbox account or team folder you can access'],
    actions: [
      act('folders.list', 'List folder contents', 'List entries of a Dropbox folder (empty path = root) with name, type and path.', ['path', 'limit']),
    ],
    primaryAction: 'folders.list',
    docs: ['https://www.dropbox.com/developers/documentation/http/documentation#files-list_folder'],
    limitations: ['Metadata listing only; no content download, upload, sharing or delete.'],
  }),
  entry({
    catalogId: '30', id: 'notion', group: 'knowledge-storage', name: 'Notion', publisher: 'Notion Labs, Inc.',
    iconSlug: 'notion',
    description: 'Find shared pages and read a selected page\'s properties and text.',
    aliases: ['Notion', 'Notion.so', 'نوشن'],
    keywords: ['pages', 'knowledge', 'wiki', 'notes', 'documents', 'search', 'ملفات', 'مستندات', 'معرفة'],
    capabilities: ['pages', 'search', 'knowledge'],
    authMethods: [AUTH.token('Notion internal integration token (Bearer)'), AUTH.oauth('Notion OAuth 2.0 public integration')],
    scopes: ['read content', 'read user info without email'],
    prerequisites: ['A Notion integration shared with the target pages (or OAuth access)', 'Notion-Version 2025-09-03 API header'],
    actions: [
      act('search', 'Search shared pages', 'Search pages/data sources the integration can access, by title.', ['query', 'limit', 'type']),
      act('pages.get', 'Read a shared page', 'Read page properties and plain text, bounded in size.', ['pageId']),
    ],
    primaryAction: 'search',
    docs: ['https://developers.notion.com/reference/post-search', 'https://developers.notion.com/reference/retrieve-a-page'],
    limitations: ['Only content explicitly shared with the integration; no writes, comments or database mutations.', 'Targets Notion-Version 2025-09-03; data_source results are summarised like pages.'],
  }),
  entry({
    catalogId: '31', id: 'confluence', group: 'knowledge-storage', name: 'Confluence', publisher: 'Atlassian',
    iconSlug: 'confluence',
    description: 'Search authorized pages and summarize a selected page.',
    aliases: ['Confluence', 'Atlassian Confluence', 'Confluence Cloud', 'كونفلوينس'],
    keywords: ['pages', 'wiki', 'search', 'knowledge', 'documents', 'CQL', 'مستندات', 'معرفة', 'ويكي'],
    capabilities: ['pages', 'search', 'wiki'],
    authMethods: [AUTH.oauth('Atlassian 3LO OAuth 2.0 (read:confluence-content.all)'), AUTH.basic('Atlassian account email + API token (Basic)')],
    scopes: ['read:confluence-content.all', 'read:confluence-space.summary'],
    prerequisites: ['An Atlassian site URL (https://your-site.atlassian.net/wiki)', 'A user who can view the spaces/pages being searched'],
    actions: [
      act('pages.search', 'Search pages', 'Search pages with CQL (default: latest modified pages) and return space/title/link.', ['cql', 'limit']),
      act('pages.get', 'Summarize a page', 'Read a page\'s title, space and plain-text excerpt from its storage body (bounded).', ['pageId', 'excerptLimit']),
    ],
    primaryAction: 'pages.search',
    docs: ['https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-content/'],
    limitations: ['HTML is stripped to plain text; images/attachments are not fetched.', 'Excerpt is bounded (default 1500 chars); no create/edit actions.'],
  }),
  entry({
    catalogId: '32', id: 'sentry', group: 'observability', name: 'Sentry', publisher: 'Functional Software, Inc.',
    iconSlug: 'sentry',
    description: 'Summarize unresolved issues for a selected project.',
    aliases: ['Sentry', 'Sentry.io', 'سنتري'],
    keywords: ['issues', 'errors', 'exceptions', 'logs', 'observability', 'alerts', 'أخطاء', 'مراقبة', 'سجلات'],
    capabilities: ['issues', 'errors', 'observability'],
    authMethods: [AUTH.token('Sentry auth token (Bearer) with org:read, project:read, event:read')],
    scopes: ['org:read', 'project:read', 'event:read'],
    prerequisites: ['A Sentry organization slug and project slug', 'An auth token allowed to read the project\'s issues'],
    actions: [
      act('issues.list', 'List unresolved issues', 'List unresolved issues for a project with level, count, users affected and last seen.', ['organization', 'project', 'query', 'limit']),
    ],
    primaryAction: 'issues.list',
    docs: ['https://docs.sentry.io/api/issues/list-a-projects-issues/'],
    limitations: ['Issue listing only (max 50); no event payloads, stack traces or resolve/mute actions. EU region needs its own base URL.'],
  }),
  entry({
    catalogId: '33', id: 'grafana', group: 'observability', name: 'Grafana', publisher: 'Grafana Labs',
    iconSlug: 'grafana',
    description: 'Search authorized dashboards.',
    aliases: ['Grafana', 'Grafana Cloud', 'جرافانا'],
    keywords: ['dashboards', 'metrics', 'observability', 'logs', 'alerts', 'مراقبة', 'لوحات'],
    capabilities: ['dashboards', 'metrics', 'observability'],
    authMethods: [AUTH.token('Grafana service account token (Bearer)'), AUTH.basic('Grafana admin/user + password (Basic)')],
    scopes: ['dashboards:read', 'folders:read'],
    prerequisites: ['Your Grafana stack URL (e.g. https://your-stack.grafana.net)', 'A service account token with dashboards:read'],
    actions: [
      act('dashboards.search', 'Search dashboards', 'Search dashboards by title/tag with folder, URL and tags.', ['query', 'limit']),
    ],
    primaryAction: 'dashboards.search',
    docs: ['https://grafana.com/docs/grafana/latest/developers/http_api/folder_dashboard_search/'],
    limitations: ['Dashboard metadata search only; no query execution, alerting or write actions.'],
  }),
  entry({
    catalogId: '34', id: 'datadog', group: 'observability', name: 'Datadog', publisher: 'Datadog, Inc.',
    iconSlug: 'datadog',
    description: 'Display monitor status within approved scope.',
    aliases: ['Datadog', 'DataDog', 'DD', 'داتادوج'],
    keywords: ['monitors', 'metrics', 'logs', 'observability', 'alerts', 'status', 'مراقبة', 'تنبيهات'],
    capabilities: ['monitors', 'observability', 'alerts'],
    authMethods: [AUTH.token('Datadog API key + Application key pair (DD-API-KEY / DD-APPLICATION-KEY)')],
    scopes: ['monitors_read'],
    prerequisites: ['A Datadog API key and Application key with monitors_read', 'The correct Datadog site base URL (e.g. api.datadoghq.eu) for your account'],
    actions: [
      act('monitors.list', 'List monitors and status', 'List monitors with overall state, type, priority and modification time.', ['limit', 'page']),
      act('monitors.get', 'Show one monitor', 'Show a selected monitor\'s name, type, overall state and options.', ['monitorId']),
    ],
    primaryAction: 'monitors.list',
    docs: ['https://docs.datadoghq.com/api/latest/monitors/#get-all-monitors'],
    limitations: ['Monitor metadata only; no metric/log queries and no mute/edit/delete.', 'Site selection is explicit; there is no silent fallback to another site.'],
  }),
  entry({
    catalogId: '35', id: 'dynatrace', group: 'observability', name: 'Dynatrace', publisher: 'Dynatrace',
    iconSlug: 'dynatrace',
    description: 'List permitted active problems.',
    aliases: ['Dynatrace', 'Dynatrace SaaS', 'دايناتريس'],
    keywords: ['problems', 'monitoring', 'observability', 'alerts', 'metrics', 'logs', 'مراقبة', 'مشاكل'],
    capabilities: ['problems', 'observability', 'alerts'],
    authMethods: [AUTH.token('Dynatrace API token (Authorization: Api-Token) with problems.read')],
    scopes: ['problems.read'],
    prerequisites: ['Your Dynatrace environment URL (https://<env>.live.dynatrace.com)', 'An API token with problems.read'],
    actions: [
      act('problems.list', 'List active problems', 'List open problems with severity, impact and start time (bounded page).', ['pageSize', 'status', 'from']),
    ],
    primaryAction: 'problems.list',
    docs: ['https://docs.dynatrace.com/docs/dynatrace-api/environment-api/problems-v2/problems/get-problems-list'],
    limitations: ['Problem listing only (max 50); no problem details, comments or closure actions.'],
  }),
  entry({
    catalogId: '36', id: 'git', group: 'local-tools', name: 'Git', publisher: 'Vanthor (local adapter)',
    iconSlug: 'git',
    description: 'Inspect status and diff in an approved worktree (read-only, bounded).',
    aliases: ['Git', 'git status', 'git diff', 'Worktree', 'جيت'],
    keywords: ['local', 'repos', 'source control', 'status', 'diff', 'worktree', 'محلي', 'كود', 'مستودع'],
    capabilities: ['local', 'repos', 'status', 'diff'],
    authMethods: [AUTH.none('Ready · No sign-in required (local approval of the repository path)')],
    scopes: ['read-only git commands inside the approved directory'],
    prerequisites: ['git executable on PATH', 'An approved directory that is a Git worktree'],
    actions: [
      act('status', 'Show worktree status', 'Read branch, ahead/behind and changed/untracked files using git status --porcelain=v1.', []),
      act('diff', 'Show worktree diff', 'Read a bounded unified diff (unstaged or staged) inside the approved worktree.', ['staged', 'file', 'maxBytes']),
    ],
    primaryAction: 'status',
    docs: ['https://git-scm.com/docs/git-status', 'https://git-scm.com/docs/git-diff'],
    limitations: ['Read-only: git status/diff only; no add, commit, checkout, fetch or push.', 'Diff output is truncated at maxBytes (default 64 KB, max 512 KB); external diff/textconv drivers are disabled.'],
    costNote: 'No cost: runs the local git executable against a repository you approve.',
  }),
  entry({
    catalogId: '37', id: 'playwright', group: 'local-tools', name: 'Playwright', publisher: 'Vanthor (local adapter)',
    iconSlug: 'playwright',
    description: 'Run an approved local browser test and return its evidence.',
    aliases: ['Playwright', 'Browser test', 'Chromium', 'Playwright Core', 'بلايرايت'],
    keywords: ['local', 'browser', 'test', 'chromium', 'screenshot', 'title', 'محلي', 'متصفح', 'اختبار'],
    capabilities: ['local', 'browser-test', 'evidence'],
    authMethods: [AUTH.none('Ready · No sign-in required (requires playwright-core and an approved URL)')],
    scopes: ['headless browser navigation to explicitly approved origins/paths'],
    prerequisites: ['playwright-core resolvable from the runtime (or modulePath configured)', 'Chromium browser binaries installed for that playwright-core', 'The target URL listed in approved URLs/origins'],
    actions: [
      act('run', 'Run approved browser check', 'Open an approved URL in headless Chromium, return status, title, console errors and optional bounded screenshot.', ['url', 'timeoutMs', 'screenshot']),
    ],
    primaryAction: 'run',
    docs: ['https://playwright.dev/docs/api/class-browser', 'https://playwright.dev/docs/api/class-page'],
    limitations: ['Not a general test runner: it opens one approved URL and collects bounded evidence; no arbitrary scripts.', 'Blocked while playwright-core is not installed/resolvable; the adapter says so explicitly.'],
    costNote: 'No cost: uses a local browser and a local or approved URL.',
  }),
  entry({
    catalogId: '38', id: 'sqlite', group: 'local-tools', name: 'SQLite', publisher: 'Vanthor (local adapter)',
    iconSlug: 'sqlite',
    description: 'Inspect the schema of a user-selected database in read-only mode.',
    aliases: ['SQLite', 'SQLite3', 'SQL', 'Database schema', 'سكولايت', 'قاعدة بيانات'],
    keywords: ['local', 'sql', 'schema', 'database', 'tables', 'read only', 'محلي', 'قاعدة بيانات', 'جداول'],
    capabilities: ['local', 'sql', 'schema'],
    authMethods: [AUTH.none('Ready · No sign-in required (local approval of the database file)')],
    scopes: ['read-only SQLite connection; schema catalog queries only'],
    prerequisites: ['Node.js 22.5+ with node:sqlite (this repo targets 24)', 'An approved .sqlite/.db file path'],
    actions: [
      act('schema.read', 'Read database schema', 'Open the database read-only and return tables, views, indexes and column definitions.', ['databasePath', 'maxObjects']),
    ],
    primaryAction: 'schema.read',
    docs: ['https://nodejs.org/api/sqlite.html', 'https://sqlite.org/sqlite.html'],
    limitations: ['Schema only: no table rows are read and no SQL supplied by the caller is executed.', 'Read-only connection plus PRAGMA query_only; bounded to 500 schema objects.'],
    costNote: 'No cost: local file read only.',
  }),
  entry({
    catalogId: '39', id: 'blender', group: 'local-tools', name: 'Blender', publisher: 'Blender Foundation (local adapter by Vanthor)',
    iconSlug: 'blender',
    description: 'Inspect a selected Blender project with a safe local adapter with automatic scripts disabled.',
    aliases: ['Blender', 'Blender CLI', 'blend file', 'بلندر'],
    keywords: ['local', '3d', 'scene', 'objects', 'blend', 'project', 'محلي', 'رسومات', 'مشروع'],
    capabilities: ['local', 'scene-inspection', '3d'],
    authMethods: [AUTH.none('Ready · No sign-in required (local approval of the .blend file)')],
    scopes: ['background inspection with --factory-startup --disable-autoexec; no file mutation'],
    prerequisites: ['Blender executable on PATH (or binaryPath configured)', 'An approved .blend file path inside the approved root'],
    actions: [
      act('scene.inspect', 'Inspect scene', 'Run Blender in background with auto-execution disabled and return scene name, frame range, collections and objects.', ['filePath']),
    ],
    primaryAction: 'scene.inspect',
    docs: ['https://docs.blender.org/manual/en/latest/advanced/command_line/arguments.html'],
    limitations: ['Runs a fixed built-in read-only inspection expression; user Python expressions are not accepted and embedded scripts stay disabled.', 'Blender binary was not installed during verification, so this adapter is stub-tested only.'],
    costNote: 'No cost: local executable.',
  }),
  entry({
    catalogId: '40', id: 'ollama', group: 'local-tools', name: 'Ollama', publisher: 'Ollama (local adapter by Vanthor)',
    iconSlug: 'ollama',
    description: 'Discover an approved local runtime and list installed models through its local HTTP API.',
    aliases: ['Ollama', 'Local LLM', 'Ollama models', 'اولاما'],
    keywords: ['local', 'models', 'llm', 'runtime', 'inference', 'local models', 'محلي', 'موديلات', 'نماذج'],
    capabilities: ['local', 'models', 'runtime'],
    authMethods: [AUTH.none('Ready · No sign-in required (local loopback only)')],
    scopes: ['loopback HTTP to 127.0.0.1:11434 and PATH executable discovery'],
    prerequisites: ['Ollama executable on PATH (optional for HTTP-only use)', 'A running local Ollama server on the configured loopback base URL'],
    actions: [
      act('runtime.discover', 'Discover local runtime', 'Find the Ollama executable on PATH and probe the local server version.', []),
      act('models.list', 'List installed models', 'Call GET /api/tags on the local Ollama server and list installed models with size and family.', ['baseUrl']),
    ],
    primaryAction: 'models.list',
    docs: ['https://docs.ollama.com/api/tags', 'https://github.com/ollama/ollama/blob/main/docs/api.md'],
    limitations: ['Loopback HTTP only (http://127.0.0.1:11434 or localhost); remote hosts are refused.', 'Returns installed model metadata only; no pull, delete, generate or chat calls.'],
    costNote: 'No cost: local runtime you already installed.',
  }),
];

// ---------------------------------------------------------------------------
// Exports + lookups
// ---------------------------------------------------------------------------

export const CATALOG_ENTRIES = Object.freeze(ENTRIES);
export const CATALOG = Object.freeze({
  schemaVersion: CATALOG_SCHEMA_VERSION,
  catalogVersion: CATALOG_VERSION,
  asOf: CATALOG_AS_OF,
  iconPack: ICON_PACK,
  groups: CATALOG_GROUPS,
  entries: CATALOG_ENTRIES,
});

const BY_ID = new Map(CATALOG_ENTRIES.map((e) => [e.id, e]));
const BY_CATALOG_ID = new Map(CATALOG_ENTRIES.map((e) => [e.catalogId, e]));

export function getCatalogEntry(id) {
  return BY_ID.get(String(id ?? '')) ?? null;
}

export function listLocalToolIds() {
  return CATALOG_ENTRIES.filter((e) => e.group === 'local-tools').map((e) => e.id);
}

/** A plain JSON-safe snapshot suitable for an offline cache / index file. */
export function getCatalogSnapshot() {
  return JSON.parse(JSON.stringify(CATALOG));
}

// ---------------------------------------------------------------------------
// Search: normalization, typo tolerance, ranking
// ---------------------------------------------------------------------------

/** Normalize Latin + Arabic text for matching (diacritics, hamza forms, ta marbuta, tatweel). */
export function normalizeSearchText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/\u0629/g, '\u0647') // ة -> ه
    .replace(/\u0649/g, '\u064A') // ى -> ي
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const tokenCache = new Map();
function tokensOf(value) {
  const normalized = normalizeSearchText(value);
  if (!normalized) return [];
  let t = tokenCache.get(normalized);
  if (!t) {
    t = [...new Set(normalized.split(' ').filter(Boolean))];
    if (tokenCache.size > 5000) tokenCache.clear();
    tokenCache.set(normalized, t);
  }
  return t;
}

/** Optimal string alignment (Damerau–Levenshtein with adjacent transposition). */
export function editDistance(a, b) {
  const s = [...String(a)];
  const t = [...String(b)];
  const m = s.length;
  const n = t.length;
  if (!m) return n;
  if (!n) return m;
  const d = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

function tokenScore(queryToken, targetToken) {
  if (queryToken === targetToken) return 1;
  if (targetToken.startsWith(queryToken) && queryToken.length >= 2) return 0.86;
  if (queryToken.length >= 3 && targetToken.includes(queryToken)) return 0.62;
  const len = [...queryToken].length;
  // Conservative typo budget: short tokens must be exact; 4–7 chars allow one edit;
  // 8+ chars allow two. This keeps unrelated words from matching by accident.
  const maxDistance = len <= 3 ? 0 : len <= 7 ? 1 : 2;
  if (maxDistance === 0) return 0;
  const d = editDistance(queryToken, targetToken);
  if (d <= maxDistance && Math.abs(len - [...targetToken].length) <= 2) return Math.max(0.32, 0.92 - d * 0.22);
  return 0;
}

function searchFields(entry) {
  // [weight, text] — name first so exact name hits rank above capability hits.
  return [
    [14, entry.name],
    [10, entry.shortName],
    [9, entry.id],
    [8, entry.aliases.join(' ')],
    [5, entry.keywords.join(' ')],
    [5, entry.capabilities.join(' ')],
    [4, entry.groupLabel],
    [4, entry.publisher],
    [2.5, entry.actions.map((a) => `${a.title} ${a.description}`).join(' ')],
    [1.5, entry.description],
  ];
}

const INDEX = new Map(CATALOG_ENTRIES.map((entry) => {
  const fields = searchFields(entry).map(([weight, text]) => ({ weight, tokens: tokensOf(text) }));
  const phrase = tokensOf(`${entry.name} ${entry.shortName} ${entry.aliases.join(' ')} ${entry.keywords.join(' ')}`).join(' ');
  return [entry.id, { fields, phrase, nameNorm: normalizeSearchText(entry.name), aliasesNorm: entry.aliases.map(normalizeSearchText) }];
}));

const MATCHED_FIELD_LABELS = ['name', 'shortName', 'id', 'aliases', 'keywords', 'capabilities', 'group', 'publisher', 'actions', 'description'];

function scoreEntry(entry, queryTokens, queryNorm) {
  const idx = INDEX.get(entry.id);
  let total = 0;
  let matchedTokens = 0;
  const matchedFields = new Set();
  for (const qt of queryTokens) {
    let best = 0;
    let bestField = -1;
    for (let fi = 0; fi < idx.fields.length; fi++) {
      for (const tt of idx.fields[fi].tokens) {
        const s = tokenScore(qt, tt) * idx.fields[fi].weight;
        if (s > best) { best = s; bestField = fi; }
      }
    }
    if (best > 0) {
      matchedTokens++;
      total += best;
      if (bestField >= 0) matchedFields.add(MATCHED_FIELD_LABELS[bestField]);
    }
  }
  if (matchedTokens === 0) return null;
  // Every query token must match at least one field (AND semantics).
  if (matchedTokens < queryTokens.length) return null;
  // Full-phrase bonuses.
  if (queryNorm && idx.nameNorm === queryNorm) total += 60;
  else if (idx.nameNorm.startsWith(queryNorm)) total += 25;
  if (queryNorm && idx.aliasesNorm.includes(queryNorm)) total += 20;
  if (queryNorm.includes(' ') && idx.phrase.includes(queryNorm)) total += 18;
  return { score: Math.round((total / Math.max(1, queryTokens.length)) * 100) / 100, matched: [...matchedFields] };
}

// ---------------------------------------------------------------------------
// Query: search + filters + grouping + counts + empty state
// ---------------------------------------------------------------------------

function asArray(v) { return v == null || v === '' ? [] : Array.isArray(v) ? v : [v]; }

function filterEntry(entry, options, extras) {
  const groups = asArray(options.groups ?? options.group);
  if (groups.length && !groups.includes(entry.group)) return false;
  const auth = asArray(options.auth);
  if (auth.length && !entry.authMethods.some((m) => auth.includes(m.kind) || auth.includes(m.id))) return false;
  const status = asArray(options.status);
  if (status.length && !status.includes(entry.verification.state) && !status.includes(entry.verification.label)) return false;
  const capability = asArray(options.capability ?? options.capabilities);
  if (capability.length && !capability.some((c) => entry.capabilities.includes(c))) return false;
  if (options.favoritesOnly && !extras.favoriteIds.has(entry.id)) return false;
  if (options.localOnly && entry.group !== 'local-tools') return false;
  return true;
}

function sortEntries(list, sort) {
  if (sort === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name));
  if (sort === 'recent') return list; // order is applied by the caller
  if (sort === 'group') return [...list].sort((a, b) => CATALOG_GROUPS.findIndex((g) => g.id === a.group) - CATALOG_GROUPS.findIndex((g) => g.id === b.group) || a.catalogId.localeCompare(b.catalogId));
  return [...list].sort((a, b) => a.catalogId.localeCompare(b.catalogId));
}

export function groupEntries(entries) {
  return CATALOG_GROUPS.map((g) => {
    const inGroup = entries.filter((e) => e.group === g.id);
    return { ...g, count: inGroup.length, entries: inGroup, ids: inGroup.map((e) => e.id) };
  }).filter((g) => g.count > 0);
}

export function catalogCounts(entries = CATALOG_ENTRIES, extras = {}) {
  const byGroup = {};
  const byStatus = {};
  const byAuthKind = {};
  for (const entry of entries) {
    byGroup[entry.group] = (byGroup[entry.group] ?? 0) + 1;
    byStatus[entry.verification.state] = (byStatus[entry.verification.state] ?? 0) + 1;
    for (const kind of new Set(entry.authMethods.map((m) => m.kind))) byAuthKind[kind] = (byAuthKind[kind] ?? 0) + 1;
  }
  const favoriteIds = extras.favoriteIds ?? new Set();
  const recentIds = extras.recentIds ?? new Set();
  return {
    total: entries.length,
    catalogTotal: CATALOG_ENTRIES.length,
    byGroup,
    byStatus,
    byAuthKind,
    favorites: entries.filter((e) => favoriteIds.has(e.id)).length,
    recents: entries.filter((e) => recentIds.has(e.id)).length,
  };
}

/**
 * Rich catalog query. Returns hits (entry + score + matched fields), grouped
 * sections with counts, filter counts and a meaningful empty state.
 *
 * options: { query, groups|group, auth, status, capability, favoritesOnly,
 *            favoriteIds, recentIds, limit, offset, sort }
 */
export function queryCatalog(options = {}) {
  const query = String(options.query ?? options.q ?? '').trim();
  const queryNorm = normalizeSearchText(query);
  const queryTokens = tokensOf(query);
  const favoriteIds = new Set(options.favoriteIds ?? []);
  const recentIds = new Set(options.recentIds ?? []);
  const extras = { favoriteIds, recentIds };

  let scored = [];
  for (const entry of CATALOG_ENTRIES) {
    if (!filterEntry(entry, options, extras)) continue;
    if (queryTokens.length === 0) {
      scored.push({ entry, score: 0, matched: [] });
      continue;
    }
    const hit = scoreEntry(entry, queryTokens, queryNorm);
    if (hit) scored.push({ entry, ...hit });
  }

  // Recent order wins when explicitly requested.
  if (options.sort === 'recent') {
    const order = [...new Set(options.recentIds ?? [])];
    scored.sort((a, b) => {
      const ai = order.indexOf(a.entry.id);
      const bi = order.indexOf(b.entry.id);
      return (ai === -1 ? Number.MAX_SAFE_INTEGER : ai) - (bi === -1 ? Number.MAX_SAFE_INTEGER : bi);
    });
  } else if (queryTokens.length) {
    scored.sort((a, b) => b.score - a.score || a.entry.catalogId.localeCompare(b.entry.catalogId));
  } else if (options.sort === 'name') {
    scored.sort((a, b) => a.entry.name.localeCompare(b.entry.name));
  } else if (options.sort === 'group') {
    scored.sort((a, b) => CATALOG_GROUPS.findIndex((g) => g.id === a.entry.group) - CATALOG_GROUPS.findIndex((g) => g.id === b.entry.group) || a.entry.catalogId.localeCompare(b.entry.catalogId));
  } else {
    scored.sort((a, b) => a.entry.catalogId.localeCompare(b.entry.catalogId));
  }

  const matchedEntries = scored.map((h) => h.entry);
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0 ? Math.min(Number(options.limit), 200) : 200;
  const offset = Number.isFinite(Number(options.offset)) && Number(options.offset) > 0 ? Number(options.offset) : 0;
  const pagedHits = scored.slice(offset, offset + limit);
  const groups = groupEntries(matchedEntries);

  const result = {
    query,
    total: scored.length,
    count: scored.length,
    offset,
    limit,
    hits: pagedHits.map((h) => ({
      id: h.entry.id,
      score: h.score,
      matched: h.matched,
      isFavorite: favoriteIds.has(h.entry.id),
      isRecent: recentIds.has(h.entry.id),
      entry: h.entry,
    })),
    entries: pagedHits.map((h) => h.entry),
    groups: groups.map((g) => ({ ...g, entries: g.entries })),
    counts: catalogCounts(matchedEntries, extras),
    applied: {
      query,
      groups: asArray(options.groups ?? options.group),
      auth: asArray(options.auth),
      status: asArray(options.status),
      capability: asArray(options.capability ?? options.capabilities),
      favoritesOnly: Boolean(options.favoritesOnly),
      limit,
      offset,
    },
    empty: scored.length === 0,
    emptyState: null,
    suggestions: [],
  };

  if (scored.length === 0) {
    const unfiltered = queryTokens.length ? CATALOG_ENTRIES.filter((e) => scoreEntry(e, queryTokens, queryNorm)).map((e) => ({ id: e.id, name: e.name })) : [];
    result.suggestions = unfiltered.slice(0, 5);
    result.emptyState = queryTokens.length
      ? {
          title: `No plugins match “${query}”`,
          message: unfiltered.length
            ? 'Matches exist but are hidden by the current filters. Clear a filter to see them.'
            : 'Try a shorter name, a provider alias, or one of the categories below.',
          remedy: unfiltered.length ? 'Clear filters' : 'Clear search',
          categories: CATALOG_GROUPS.map((g) => ({ id: g.id, label: g.label })),
        }
      : {
          title: 'No plugins in this view',
          message: 'No catalog entry matches the selected filters.',
          remedy: 'Clear filters',
          categories: CATALOG_GROUPS.map((g) => ({ id: g.id, label: g.label })),
        };
  }
  return result;
}

/** Convenience: ranked entries for a query (no pagination wrapper). */
export function searchCatalog(query, options = {}) {
  return queryCatalog({ ...options, query }).entries;
}

// ---------------------------------------------------------------------------
// Favorites / recents (pure, host persists the state)
// ---------------------------------------------------------------------------

export function getFavoriteEntries(ids = []) {
  const set = new Set(asArray(ids));
  return CATALOG_ENTRIES.filter((e) => set.has(e.id));
}

export function getRecentEntries(ids = [], limit = 8) {
  const out = [];
  const seen = new Set();
  for (const id of asArray(ids)) {
    if (seen.has(id)) continue;
    const e = BY_ID.get(id);
    if (!e) continue;
    seen.add(id);
    out.push(e);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Small state machine for Favorites and Recents. The host is responsible for
 * persisting `state()` (e.g. in its settings store); this helper never writes
 * to disk and never invents an entry that is not in the catalog.
 */
export function createCatalogPreferences({ favorites = [], recents = [], maxRecents = 8 } = {}) {
  const clean = (ids, limit = Infinity) => {
    const out = [];
    for (const id of asArray(ids)) {
      if (!BY_ID.has(id) || out.includes(id)) continue;
      out.push(id);
      if (out.length >= limit) break;
    }
    return out;
  };
  let fav = clean(favorites);
  let rec = clean(recents, maxRecents);
  return {
    state() { return { favorites: [...fav], recents: [...rec] }; },
    favoriteIds() { return [...fav]; },
    recentIds(limit = maxRecents) { return rec.slice(0, limit); },
    isFavorite(id) { return fav.includes(id); },
    toggleFavorite(id) {
      if (!BY_ID.has(id)) throw new Error(`unknown catalog entry: ${String(id)}`);
      if (fav.includes(id)) { fav = fav.filter((x) => x !== id); return false; }
      fav = [...fav, id];
      return true;
    },
    recordRecent(id, at = Date.now()) {
      if (!BY_ID.has(id)) throw new Error(`unknown catalog entry: ${String(id)}`);
      rec = [id, ...rec.filter((x) => x !== id)].slice(0, maxRecents);
      return { ids: [...rec], at, entry: BY_ID.get(id) };
    },
    clearRecent() { rec = []; },
    favorites() { return getFavoriteEntries(fav); },
    recents(limit = maxRecents) { return getRecentEntries(rec, limit); },
    /** Bulk enable helper for local tools: returns ids only; the caller still runs each permission check. */
    localToolIds() { return listLocalToolIds(); },
  };
}

// ---------------------------------------------------------------------------
// Bridge to the existing plugin registry (manifest is validated by index.js)
// ---------------------------------------------------------------------------

const PLUGIN_TYPE_BY_GROUP = {
  cloud: 'integration',
  'source-control-ci': 'integration',
  'delivery-infrastructure': 'infrastructure',
  'planning-design': 'integration',
  collaboration: 'integration',
  'knowledge-storage': 'integration',
  observability: 'integration',
  'local-tools': 'tool',
};

const LOCAL_FILE_GROUPS = new Set(['git', 'sqlite', 'blender', 'playwright']);

function toolNameFor(entryId, actionId) {
  return `${entryId}_${actionId}`.replace(/[^a-z0-9_-]+/g, '_').toLowerCase().slice(0, 64);
}

/**
 * Convert a catalog entry into a manifest accepted by validatePluginManifest in
 * index.js (kept read-only here). This is how built-in catalog entries share
 * the existing permission review and enablement path with user plugins.
 */
export function toPluginManifest(entryOrId) {
  const entry = typeof entryOrId === 'string' ? getCatalogEntry(entryOrId) : entryOrId;
  if (!entry || !BY_ID.has(entry.id)) throw new Error('unknown catalog entry');
  const permissions = ['project:read'];
  if (LOCAL_FILE_GROUPS.has(entry.id) || entry.group === 'local-tools') permissions.push('files:project-read');
  if (entry.id === 'ollama') permissions.push('network:loopback');
  const tools = entry.actions.slice(0, 64).map((a) => ({
    name: toolNameFor(entry.id, a.id),
    description: `${a.title}: ${a.description}`.slice(0, 500),
  }));
  return {
    id: entry.id,
    name: entry.name,
    version: CATALOG_VERSION,
    apiVersion: '1',
    type: PLUGIN_TYPE_BY_GROUP[entry.group] ?? 'integration',
    description: `${entry.description} Read-only via the V6.5 adapter contract; credentials stay in the OS keychain.`.slice(0, 1000),
    publisher: entry.publisher,
    license: 'Proprietary Vanthor adapter; icon reference licensed separately',
    homepage: entry.docs[0],
    permissions,
    tools,
  };
}

// Convenience aliases for UI integration code.
export { groupEntries as groupCatalog, catalogCounts as getCatalogCounts };
