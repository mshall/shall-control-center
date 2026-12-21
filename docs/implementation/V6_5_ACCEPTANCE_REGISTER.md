# Shall Control Center V6.5 — Acceptance and 40-plugin matrix

Baseline integration `fd92cfb`. **Live verified plugins: 0 / 40 at baseline.** Mock/simulated responses never count as working vendor integrations.

## Test categories

| ID | Required proof | Status |
|---|---|---|
| Inline queue | Stream A, enqueue B/C/D, edit B, delete D, send C now; actual execution order/transcript/draft | Pending |
| Concurrency | Double-click Send now/race mobile delete vs desktop edit/restart dispatch/reconnect; single revision/no duplicate effects; ambiguous outcomes reconciled | Pending |
| Goals | Create from prompt/edit criteria/pause during execution/enqueue more/relaunch/resume/delete/progress/child handling/history/no restart | Partial | w48 service/migration 0063 merged (17 tests): lifecycle/revisions/pause/resume/proof/integrity; no HTTP/UI/composer/scheduler binding |
| Plugin inventory | Search/category/keyboard/all 40 icons/details/setup/health/tool discovery/actual minimum operation/disablement per row | Pending |
| Browser authentication | Return/denied/partial/wrong state/stale callback after switch/two simultaneous/expiry/revocation/reconnect; logs safe | Pending |
| Local tools | Enable once and use Chat/Code/Game Studio; restrict one workspace enforced desktop/mobile/queued; disable pending call | Pending |
| Isolation | Two Shall accounts/workspaces/provider accounts similar names: no cross-account search/notifications/tools/history/drafts | Pending |
| Navigation and appearance | Expanded/collapsed/all modes/deep links/light/dark/system/en/ar/keyboard/screen reader/reduced motion/high zoom; eye animation; idle usage | Partial | w50 motion component merged + v3-shell animated logo wired (15 tests, static); language/theme quick controls/Settings logo motion UI/unified sidebar IA pending; no live Chrome motion screenshot yet |
| Recovery | Full quit/reopen from Dock without terminal; user/window/workspace/mode/drafts/queue/Goals/verified connection state; one runtime/no duplicate callbacks | Pending |

## 40-plugin inventory (each tracked individually)

States: **Pending audit** / Configuration required / Implemented and simulated only / Live verified / Blocked / Missing. At baseline all are **Pending audit — 0 live verified**.

| ID | Group | Plugin | Status | Icon source / auth / tested operation |
|---|---|---|---|---|
| 01 | Cloud | Amazon Web Services (AWS) | Pending audit | none merged yet; minimum action pending |
| 02 | Cloud | Google Cloud (GCP) | Pending audit | none merged yet; minimum action pending |
| 03 | Cloud | Microsoft Azure | Pending audit | none merged yet; minimum action pending |
| 04 | Cloud | Huawei Cloud | Pending audit | none merged yet; minimum action pending |
| 05 | Cloud | Cloudflare | Pending audit | none merged yet; minimum action pending |
| 06 | Cloud | DigitalOcean | Pending audit | none merged yet; minimum action pending |
| 07 | Source control & CI | GitHub | Pending audit | none merged yet; minimum action pending |
| 08 | Source control & CI | GitLab | Pending audit | none merged yet; minimum action pending |
| 09 | Source control & CI | Bitbucket | Pending audit | none merged yet; minimum action pending |
| 10 | Source control & CI | Azure DevOps | Pending audit | none merged yet; minimum action pending |
| 11 | Source control & CI | CircleCI | Pending audit | none merged yet; minimum action pending |
| 12 | Delivery & infrastructure | Docker | Pending audit | none merged yet; minimum action pending |
| 13 | Delivery & infrastructure | Kubernetes | Pending audit | none merged yet; minimum action pending |
| 14 | Delivery & infrastructure | Vercel | Pending audit | none merged yet; minimum action pending |
| 15 | Delivery & infrastructure | Netlify | Pending audit | none merged yet; minimum action pending |
| 16 | Delivery & infrastructure | HCP Terraform | Pending audit | none merged yet; minimum action pending |
| 17 | Planning & design | Jira | Pending audit | none merged yet; minimum action pending |
| 18 | Planning & design | Linear | Pending audit | none merged yet; minimum action pending |
| 19 | Planning & design | Asana | Pending audit | none merged yet; minimum action pending |
| 20 | Planning & design | Trello | Pending audit | none merged yet; minimum action pending |
| 21 | Planning & design | Figma | Pending audit | none merged yet; minimum action pending |
| 22 | Collaboration | Slack | Pending audit | none merged yet; minimum action pending |
| 23 | Collaboration | Microsoft Teams | Pending audit | none merged yet; minimum action pending |
| 24 | Collaboration | Discord | Pending audit | none merged yet; minimum action pending |
| 25 | Collaboration | Gmail | Pending audit | none merged yet; minimum action pending |
| 26 | Collaboration | Google Calendar | Pending audit | none merged yet; minimum action pending |
| 27 | Knowledge & storage | Google Drive | Pending audit | none merged yet; minimum action pending |
| 28 | Knowledge & storage | OneDrive | Pending audit | none merged yet; minimum action pending |
| 29 | Knowledge & storage | Dropbox | Pending audit | none merged yet; minimum action pending |
| 30 | Knowledge & storage | Notion | Pending audit | none merged yet; minimum action pending |
| 31 | Knowledge & storage | Confluence | Pending audit | none merged yet; minimum action pending |
| 32 | Observability | Sentry | Pending audit | none merged yet; minimum action pending |
| 33 | Observability | Grafana | Pending audit | none merged yet; minimum action pending |
| 34 | Observability | Datadog | Pending audit | none merged yet; minimum action pending |
| 35 | Observability | Dynatrace | Pending audit | none merged yet; minimum action pending |
| 36 | Local tools | Git | Pending audit | none merged yet; minimum action pending |
| 37 | Local tools | Playwright | Pending audit | none merged yet; minimum action pending |
| 38 | Local tools | SQLite | Pending audit | none merged yet; minimum action pending |
| 39 | Local tools | Blender | Pending audit | none merged yet; minimum action pending |
| 40 | Local tools | Ollama | Pending audit | none merged yet; minimum action pending |
