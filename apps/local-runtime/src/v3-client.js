import { renderShallLogo } from '/brand/shall-53B/shall-logo.js';
import {
  createAuthorizationContext, createNavigationState, navigationReducer, parseRoute, RouteError,
  routesEqual, selectAccessibleLabels, selectExperienceTabs, serializeRoute,
} from './experienceRoute.js';
import {
  pluginDiscoverCss, createDiscoverState, discoverReducer, buildDiscoverModel, renderDiscover,
  createToolsPickerState, toolsPickerReducer, buildToolsPickerModel, renderToolsPicker,
  discoverKeydown, toolsPickerKeydown, discoverActionFromDataset, toolsActionFromDataset,
} from './pluginDiscover.js';
import { createUpdateCenterController, UPDATE_CENTER_STYLES, explainUpdateCode } from './updateCenter.js';
import {
  logoMotionSettingState, themeQuickControlState, languageQuickControlState,
  normalizeLogoMotionPreference, LOGO_MOTION_SETTING_KEY,
} from './logoMotion.js';
import {
  createSidebarModel, readSidebarPreferences, writeSidebarPreferences,
  toggleSidebarGroup, setSidebarRailCollapsed,
  SIDEBAR_PREFERENCES_KEY, resolveSidebarKey, sidebarDrawerReducer,
  createSidebarDrawerState, resolveSidebarDrawerFocus,
} from './sidebarModel.js';
// Shall Control Center V3.0 browser shell.
// No external dependencies or CDN imports. All data comes from the same
// authenticated runtime APIs as the desktop and mobile remote clients.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const STATUS = {
  in_progress: { label: 'In Progress' }, done: { label: 'Done' }, blocked: { label: 'Blocked' },
  pending: { label: 'Pending' }, action_required: { label: 'Action Required From Me' },
};
const RAW_STATUS = { queued: 'Queued', waiting: 'Waiting', running: 'Running', completed: 'Completed', failed: 'Failed', blocked: 'Blocked', cancelled: 'Cancelled', scheduled: 'Scheduled' };
const VIEW_META = {
  home: ['Home', 'What changed, what is running and what needs you'],
  chat: ['Chat', 'Think, delegate and verify in one calm workspace'],
  code: ['Code', 'Engineering workspace with projects, execution and evidence'],
  game: ['Game Studio', 'Original games from concept to playable builds'],
  goals: ['Goals', 'Owner-set outcomes with acceptance criteria and verified progress'],
  queue: ['Queue', 'Prompts running, queued or waiting in this project'],
  knowledge: ['Knowledge', 'Project-scoped records that keep agents aligned'],
  'code-files': ['Files', 'Linked repositories, local paths and isolated worktrees'],
  'code-changes': ['Changes', 'Prompt-linked change evidence for this project'],
  'code-tests': ['Tests', 'Recorded verification readiness for this project'],
  'game-overview': ['Overview', 'Game projects, engines and honest studio checkpoints'],
  'game-gdd': ['GDD', 'Design documents for each game project'],
  'game-assets': ['Assets', 'Characters, worlds, animation, audio and cinematics'],
  'game-builds': ['Builds', 'Checkpointed local build jobs'],
  'game-play': ['Play', 'Playable slices and preview links'],
  'game-workforce': ['Workforce', 'Planned production roles for each game'],
  backlog: ['Backlog', 'Every prompt has a home, an owner and a next state'],
  progress: ['Progress', 'Evidence-based completion across every execution prompt'],
  actions: ['Action Required', 'Decisions only you can make — grouped and actionable'],
  intelligence: ['Proactive', 'Detected findings with evidence, deduplication and explicit response policy'],
  missions: ['Missions', 'Long-running strategic objectives with lifecycle, bounded autonomy and immutable history'],
  reality: ['Engineering Reality', 'Capability evidence across requirements, implementation, integration, runtime, journey, business and operations'],
  autopilot: ['Prompt Autopilot', 'Evidence-based gap detection and bounded corrective planning'],
  handoffs: ['Context Handoff', 'Versioned portable context packages for continuing work with another qualified agent'],
  memory: ['Memory', 'Owner-controlled preferences with scope, provenance, approval and immutable versions'],
  specs: ['Smart Spec Builder', 'Structured, classified specifications with review workflow and mission conversion'],
  graph: ['Context Graph', 'Project-scoped observed and inferred relationships with evidence, provenance and impact analysis'],
  challenger: ['Challenger', 'Independent critical review of decisions, assumptions and completion claims'],
  templates: ['Startup Templates', 'Reusable company/product templates with preview, versions and project instantiation'],
  modelevolution: ['Model Evolution', 'Champion vs Challenger qualification with measured comparisons, promotion and rollback'],
  variants: ['Variants', 'Compare parallel implementation candidates side by side without automatic merging'],
  synthetic: ['Synthetic Journeys', 'Synthetic personas and evidence-bearing journey results, explicitly not human research'],
  outcomes: ['Outcome Economics', 'Verified outcomes, classed usage costs and no fabricated cost-per-outcome'],
  market: ['Product Intelligence', 'Source-tracked market observations and reviewable opportunity backlog'],
  design: ['Shall Design Studio', 'Design systems, tokens, component inventory and visual annotations with explicit review checks'],
  previews: ['Managed Previews', 'Authorized preview scope, owner takeover/handover and append-only control history'],
  compute: ['Compute Network', 'Authorized engineering worker nodes with capabilities, heartbeats and expiring work leases'],
  commercial: ['Commercial Readiness', 'Edition templates, plan assignment, feature entitlement overrides and honest bookkeeping boundaries'],
  objectives: ['Objectives', 'Strategic objectives, explicit scope and evidence-gated milestones'],
  verify: ['Verify Everything', 'Independent verification runs, findings and readiness facts'],
  traceability: ['Traceability', 'Original prompt requirements linked to tests, files and evidence'],
  agents: ['Agents', 'Configured agents and their live availability'],
  plugins: ['Plugins', 'Extend Shall without editing the core application'],
  artifacts: ['Artifacts', 'Reports, files and outputs created by your agents'],
  automations: ['Automations', 'Scheduled work that runs when your Mac is available'],
  remote: ['Remote Control', 'Continue the same work from your phone over a private network'],
  settings: ['Settings', 'Your workspace, appearance and runtime'],
};
const VIEW_META_AR = {
  home: ['الرئيسية', 'ما الذي تغيّر، وما الذي يعمل الآن، وما يحتاج إليك'],
  chat: ['المحادثة', 'فكّر ووكّل وتحقق في مساحة عمل واحدة هادئة'],
  code: ['الكود', 'مساحة هندسية فيها المشاريع والتنفيذ والأدلة'],
  game: ['استوديو الألعاب', 'ألعاب أصلية من الفكرة إلى نسخ قابلة للعب'],
  goals: ['الأهداف', 'نتائج يحددها المالك مع معايير قبول وتقدّم متحقق'],
  queue: ['قائمة الانتظار', 'طلبات تعمل أو في قائمة الانتظار أو تنتظر السعة في هذا المشروع'],
  knowledge: ['المعرفة', 'سجلات على مستوى المشروع تبقي الوكلاء متوافقين'],
  'code-files': ['الملفات', 'المستودعات المرتبطة والمسارات المحلية وأشجار العمل المعزولة'],
  'code-changes': ['التغييرات', 'أدلة التغيير المرتبطة بالطلبات لهذا المشروع'],
  'code-tests': ['الاختبارات', 'جاهزية التحقق المسجلة لهذا المشروع'],
  'game-overview': ['نظرة عامة', 'مشاريع الألعاب والمحركات ونقاط تحقق الاستوديو الصادقة'],
  'game-gdd': ['مستند التصميم (GDD)', 'وثائق التصميم لكل مشروع لعبة'],
  'game-assets': ['الأصول', 'الشخصيات والعوالم والرسوم المتحركة والصوت والمشاهد السينمائية'],
  'game-builds': ['البنيات', 'مهام البناء المحلية المحفوظة عند نقاط التحقق'],
  'game-play': ['اللعب', 'المقاطع القابلة للعب وروابط المعاينة'],
  'game-workforce': ['فريق العمل', 'أدوار الإنتاج المخطط لها لكل لعبة'],
  backlog: ['قائمة العمل', 'لكل طلب مكان ومالك وحالة تالية'],
  progress: ['التقدّم', 'إكمال قائم على الأدلة لكل طلب تنفيذ'],
  actions: ['يتطلب إجراءً', 'قرارات لا يستطيع اتخاذها غيرك — مجمّعة وقابلة للتنفيذ'],
  intelligence: ['الاستباقية', 'نتائج مكتشفة بأدلة، مع منع التكرار وسياسة استجابة واضحة'],
  missions: ['المهام', 'أهداف استراتيجية طويلة الأمد بدورة حياة واستقلالية محدودة وسجل غير قابل للتغيير'],
  reality: ['واقع الهندسة', 'أدلة القدرات عبر المتطلبات والتنفيذ والتكامل والتشغيل والرحلات والأعمال والعمليات'],
  autopilot: ['الطيار الآلي للطلبات', 'اكتشاف الفجوات بالأدلة وتخطيط تصحيحي محدود'],
  handoffs: ['تسليم السياق', 'حزم سياق محمولة ومؤرّخة لمواصلة العمل مع وكيل مؤهل آخر'],
  memory: ['الذاكرة', 'تفضيلات يتحكم بها المالك مع نطاق ومصدر وموافقة وإصدارات ثابتة'],
  specs: ['بناء المواصفات', 'مواصفات منظمة ومصنّفة مع سير مراجعة وتحويل إلى مهمة'],
  graph: ['رسم السياق', 'علاقات مرصودة ومستنتجة داخل المشروع مع الأدلة والمصدر وتحليل الأثر'],
  challenger: ['المتحدّي', 'مراجعة نقدية مستقلة للقرارات والافتراضات ومزاعم الإنجاز'],
  templates: ['قوالب البدء', 'قوالب شركة/منتج قابلة لإعادة الاستخدام مع معاينة وإصدارات وإنشاء مشروع'],
  modelevolution: ['تطوّر النماذج', 'تأهيل البطل مقابل المتحدّي بمقارنات مقاسة وترقية واسترجاع'],
  variants: ['البدائل', 'قارن مرشحي التنفيذ المتوازيين جنباً إلى جنب دون دمج تلقائي'],
  synthetic: ['الرحلات الاصطناعية', 'شخصيات وأدلة رحلات اصطناعية فقط — ليست أبحاث مستخدمين حقيقية'],
  outcomes: ['اقتصاد النتائج', 'نتائج متحققة واستخدام مصنّف للتكاليف دون اختلاق تكلفة لكل نتيجة'],
  market: ['ذكاء المنتج', 'ملاحظات سوق موثّقة المصدر وقائمة فرص قابلة للمراجعة'],
  design: ['استوديو التصميم', 'أنظمة تصميم ورموز ومكونات وتعليقات بصرية مع فحوص مراجعة واضحة'],
  previews: ['المعاينات المُدارة', 'نطاق معاينة مصرّح به وتحكم المالك وتسليم وسجل تحكم ملحق'],
  compute: ['شبكة الحوسبة', 'عقد عمل هندسية مصرّح بها مع القدرات ونبضات الحياة وعقود عمل منتهية الصلاحية'],
  commercial: ['الجاهزية التجارية', 'قوالب إصدارات وتعيين خطط وتجاوزات صلاحيات وحدود محاسبة صادقة'],
  objectives: ['الأهداف', 'أهداف استراتيجية ونطاق صريح ومعالم مشروطة بالأدلة'],
  verify: ['تحقّق من كل شيء', 'جولات تحقق مستقلة ونتائج وحقائق جاهزية'],
  traceability: ['قابلية التتبّع', 'متطلبات الطلب الأصلية مرتبطة بالاختبارات والملفات والأدلة'],
  agents: ['الوكلاء', 'وكلاء مضبوطون وتوفرهم المباشر'],
  plugins: ['الإضافات', 'وسّع Shall دون تعديل التطبيق الأساسي'],
  artifacts: ['المخرجات', 'تقارير وملفات ومخرجات أنشأها وكلاؤك'],
  automations: ['الأتمتة', 'عمل مجدول يعمل عندما يكون جهاز Mac متاحاً'],
  remote: ['التحكّم عن بُعد', 'واصل العمل نفسه من هاتفك عبر شبكة خاصة'],
  settings: ['الإعدادات', 'مساحة عملك ومظهرها ووقت التشغيل'],
};
const NAV_LABELS_AR = {
  home: 'الرئيسية', chat: 'المحادثة', backlog: 'قائمة العمل', progress: 'التقدّم', actions: 'يتطلب إجراءً',
  intelligence: 'الاستباقية', missions: 'المهام', reality: 'واقع الهندسة', autopilot: 'الطيار الآلي',
  handoffs: 'تسليم السياق', memory: 'الذاكرة', specs: 'بناء المواصفات', graph: 'رسم السياق',
  challenger: 'المتحدّي', templates: 'القوالب', modelevolution: 'تطوّر النماذج', variants: 'البدائل',
  synthetic: 'رحلات اصطناعية', outcomes: 'النتائج', market: 'ذكاء المنتج', design: 'استوديو التصميم',
  previews: 'المعاينات', compute: 'شبكة الحوسبة', commercial: 'التجارية', objectives: 'الأهداف',
  verify: 'تحقّق من كل شيء', traceability: 'قابلية التتبّع', agents: 'الوكلاء', plugins: 'الإضافات',
  artifacts: 'المخرجات', automations: 'الأتمتة', remote: 'التحكّم عن بُعد', settings: 'الإعدادات',
};
const MODE_META_AR = {
  simple: { label: 'بسيط', description: 'مساحة محادثة هادئة. تبقى الأدوات المتقدمة بعيدة عن الطريق.' },
  professional: { label: 'احترافي', description: 'لوحات هندسة وأدوات وكلاء إلى جانب المحادثة نفسها.' },
  command: { label: 'مركز القيادة', description: 'عرض تنفيذي مع الأهداف والتحقق وقابلية التتبّع.' },
};
const UI_TEXT_AR = {
  skipToContent: 'انتقل إلى المحتوى', newChat: 'محادثة جديدة', search: 'بحث', projects: 'المشاريع',
  recents: 'الأحدث', localWorkspace: 'مساحة عمل محلية', allProjects: 'كل المشاريع',
  composerPlaceholder: 'راسل Shall…  / للأوامر، ⇧↵ لسطر جديد',
  settingsLanguage: 'اللغة والاتجاه',
  settingsLanguageDesc: 'اختر لغة واجهة الشل. تتبدّل عناوين التنقل والعروض الأساسية؛ يبقى المحتوى التفصيلي للنماذج بالإنجليزية في هذه المرحلة.',
  sidebarShowMore: 'عرض المزيد', sidebarShowEarlier: 'عرض الأقدم', sidebarLeft: 'متبقٍ',
  conversationActions: 'إجراءات المحادثة',
  settingsSearchLabel: 'ابحث في الإعدادات', settingsSearchPlaceholder: 'ابحث في الإعدادات…',
  settingsSearchClear: 'مسح', settingsSearchNoResults: 'لا توجد أقسام مطابقة',
};
const NAV = [
  { id: 'home', label: 'Home', icon: '⌂' },
  { id: 'chat', label: 'Chat', icon: '◌' },
  { id: 'backlog', label: 'Backlog', icon: '☰' },
  { id: 'progress', label: 'Progress', icon: '◔' },
  { id: 'actions', label: 'Action Required', icon: '◉', badge: 'actions' },
  { id: 'intelligence', label: 'Proactive', icon: '◈', secondary: true },
  { id: 'missions', label: 'Missions', icon: '▷', secondary: true },
  { id: 'reality', label: 'Reality', icon: '◆', secondary: true },
  { id: 'autopilot', label: 'Autopilot', icon: '⟳', secondary: true },
  { id: 'handoffs', label: 'Handoff', icon: '⇄', secondary: true },
  { id: 'memory', label: 'Memory', icon: '▤', secondary: true },
  { id: 'specs', label: 'Spec Builder', icon: '✎', secondary: true },
  { id: 'graph', label: 'Context Graph', icon: '⊞', secondary: true },
  { id: 'challenger', label: 'Challenger', icon: '⚔', secondary: true },
  { id: 'templates', label: 'Templates', icon: '▦', secondary: true },
  { id: 'modelevolution', label: 'Model Evolution', icon: '△', secondary: true },
  { id: 'variants', label: 'Variants', icon: '⑂', secondary: true },
  { id: 'synthetic', label: 'Synthetic Journeys', icon: '☺', secondary: true },
  { id: 'outcomes', label: 'Outcomes', icon: '◫', secondary: true },
  { id: 'market', label: 'Product Intel', icon: '◍', secondary: true },
  { id: 'design', label: 'Design Studio', icon: '✧', secondary: true },
  { id: 'previews', label: 'Previews', icon: '⊡', secondary: true },
  { id: 'compute', label: 'Compute Network', icon: '▥', secondary: true },
  { id: 'commercial', label: 'Commercial', icon: '▦', secondary: true },
  { id: 'objectives', label: 'Objectives', icon: '◎', secondary: true },
  { id: 'verify', label: 'Verify Everything', icon: '✓', secondary: true },
  { id: 'traceability', label: 'Traceability', icon: '⇢', secondary: true },
  { id: 'agents', label: 'Agents', icon: '◇' },
  { id: 'plugins', label: 'Plugins', icon: '⬡' },
  { id: 'artifacts', label: 'Artifacts', icon: '▣' },
  { id: 'automations', label: 'Automations', icon: '◷' },
  { id: 'remote', label: 'Remote Control', icon: '⌁' },
  { id: 'settings', label: 'Settings', icon: '⚙' },
];
const PRIMARY_TABS = [
  { id: 'chat', label: 'Chat', icon: '◌' },
  { id: 'code', label: 'Code', icon: '⌘' },
  { id: 'game', label: 'Game Studio', icon: '✦' },
];
const PRIMARY_LABELS_AR = { chat: 'الدردشة', code: 'الكود', game: 'استوديو الألعاب' };
const MODE_META = {
  simple: { label: 'Simple', description: 'Calm conversational workspace. Advanced tools stay out of the way.' },
  professional: { label: 'Professional', description: 'Engineering panels and agent tools alongside the same conversation.' },
  command: { label: 'Command Center', description: 'Executive view with objectives, verification and traceability.' },
};
const MODE_VISIBLE = {
  simple: new Set(['home', 'chat', 'code', 'game', 'backlog', 'progress', 'actions', 'settings']),
  professional: new Set(['home', 'chat', 'code', 'game', 'backlog', 'progress', 'actions', 'intelligence', 'agents', 'plugins', 'artifacts', 'automations', 'memory', 'specs', 'templates', 'modelevolution', 'variants', 'synthetic', 'outcomes', 'market', 'design', 'previews', 'compute', 'commercial', 'remote', 'settings']),
  command: new Set([...NAV.map((item) => item.id), 'code', 'game']),
};
// The V6.5 unified sidebar IA exposes these views regardless of the legacy
// Simple / Professional / Command Center preference. Keep the mode switch from
// navigating the owner away from a view the sidebar always offers.
const SIDEBAR_ADDED_VIEWS = ['goals', 'queue', 'knowledge', 'code-files', 'code-changes', 'code-tests', 'game-overview', 'game-gdd', 'game-assets', 'game-builds', 'game-play', 'game-workforce'];
for (const modeId of Object.keys(MODE_VISIBLE)) for (const viewId of SIDEBAR_ADDED_VIEWS) MODE_VISIBLE[modeId].add(viewId);
const MODE_HELP = {
  ask: 'Answers only. Does not change files or run tools.',
  think: 'Reasons through a question without side effects.',
  plan: 'Read-only planning and decomposition; no edits.',
  execute: 'Runs the controlled coding loop in an authorized repository/worktree, with verification and evidence.',
  review: 'Read-only review of code, evidence and risk.',
  research: 'Gathers and summarizes context without edits.',
  discuss: 'Conversation and clarification without side effects.',
  autonomous: 'Runs the controlled coding loop with workspace-write authorization. Still bounded by policy, classification and verification.',
};
const state = {
  mode: ['simple', 'professional', 'command'].includes(localStorage.getItem('shall.v3.mode')) ? localStorage.getItem('shall.v3.mode') : 'simple',
  workspaces: [], workspacesError: null, projects: [], projectsWorkspaceId: null, projectsError: null,
  roles: [],
  conversations: [], messages: [], chatTimer: null,
  backlogs: [], backlogItems: [], backlogId: 'all', backlogMode: 'list', backlogCategory: 'all', backlogQuery: '', backlogSelected: new Set(),
  progress: [], progressCounts: { all: 0, in_progress: 0, done: 0, blocked: 0, pending: 0, action_required: 0, cancelled: 0 },
  progressDetails: {}, progressExpanded: new Set(JSON.parse(localStorage.getItem('shall.v3.expanded') || '[]')),
  progressFilters: new Set(), progressQuery: '', progressTimer: null,
  actions: [], actionCounts: 0,
  agents: [], plugins: [], artifacts: [], devices: [], remotePair: null,
  pendingFiles: [], draftTimer: null, progressDetailLoading: new Set(),
  projectRuns: [], queueItems: [], queueCounts: { running: 0, queued: 0, waiting: 0 }, queueOpen: true,
  queueExpanded: new Set(), queueEdit: null, queueUndo: null, queueNotice: null, queueError: null,
  queueLoaded: false, queueTimer: null, queueUiBound: false,
  goals: [], goalsLoaded: false, goalSelectionId: null, goalPickerContext: null, goalCreateContext: null,
  permissionMode: 'auto', permissionGrant: null,
  paletteItems: [], paletteIndex: 0, modalCleanup: null, pendingCommand: null, homePeriod: 'today',
  auth: defaultAuthState(),
  emergency: null,
};
// V6.2: one authoritative navigation state (experienceRoute.js) owns
// workspaceId + experience + projectId + view (+ conversationId/folderId).
// state.view / state.primaryTab / state.projectId / state.conversationId are
// read-only getters derived from `nav.route` so every existing renderer reads
// the same single source of truth. There is no second active flag.
let nav = null;
let navContext = null;
Object.defineProperties(state, {
  workspaceId: { get: () => (nav ? nav.route.workspaceId : null) },
  view: { get: () => (nav ? nav.route.view : 'chat') },
  primaryTab: { get: () => (nav ? nav.route.experience : 'chat') },
  projectId: { get: () => (nav ? nav.route.projectId : null) },
  conversationId: { get: () => (nav ? nav.route.conversationId : null) },
  folderId: { get: () => (nav ? nav.route.folderId : null) },
});
if (!MODE_VISIBLE[state.mode]) state.mode = 'simple';
let modalReturnFocus = null;
let paletteReturnFocus = null;

function toast(message) {
  const el = $('#v3-toast'); if (!el) return;
  el.textContent = message; el.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { el.hidden = true; }, 3200);
}

async function api(path, opts = {}) {
  const epoch = state.auth.epoch;
  const headers = { ...(opts.headers || {}) };
  if (opts.body !== undefined && !(opts.body instanceof FormData) && !headers['content-type']) headers['content-type'] = 'application/json';
  const res = await fetch(path, { ...opts, headers });
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  // A sign-out / lock clears the workspace while requests may still be in
  // flight. Never apply a response from before that boundary to the new state.
  if (state.auth.epoch !== epoch) { const error = new Error('Session changed — this response was ignored.'); error.code = 'auth/epoch-changed'; error.status = 401; throw error; }
  if (!res.ok) { const error = new Error((data && data.error) || `HTTP ${res.status}`); error.status = res.status; error.data = data; throw error; }
  return data;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body ?? {}) });
const patch = (path, body) => api(path, { method: 'PATCH', body: JSON.stringify(body ?? {}) });
function projectQuery(extra = '') {
  const q = new URLSearchParams();
  if (state.projectId) q.set('projectId', state.projectId);
  if (extra) for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  const s = q.toString(); return s ? `?${s}` : '';
}
function safeDownloadName(value, fallback = 'download') {
  const name = String(value || '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
  return name || fallback;
}
function downloadBlobText(content, mime, filename) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a'); a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function listOrNone(items, render, empty = 'None recorded.') {
  return items && items.length ? items.map(render).join('') : `<div class="muted small">${esc(empty)}</div>`;
}
function categoryOf(status, openActions = 0) {
  if (openActions > 0 && status !== 'completed' && status !== 'cancelled') return 'action_required';
  if (status === 'running') return 'in_progress';
  if (status === 'completed') return 'done';
  if (status === 'failed' || status === 'blocked') return 'blocked';
  if (status === 'cancelled') return 'cancelled';
  return 'pending';
}
function statusBadge(category, raw) {
  const label = category === 'cancelled' ? (RAW_STATUS[raw] || 'Cancelled') : (STATUS[category]?.label ?? RAW_STATUS[raw] ?? raw ?? 'Pending');
  return `<span class="status st-${esc(category)}" title="${esc(RAW_STATUS[raw] ?? raw ?? '')}">${esc(label)}</span>`;
}
function rawBadge(raw) { return statusBadge(categoryOf(raw), raw); }
function fmtTime(iso) {
  if (!iso) return '';
  try { return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  catch { return String(iso).slice(0, 16); }
}
function conversationStorageKey(projectId = state.projectId) { return `shall.v3.conversation.${projectId || 'none'}`; }
function rememberConversation(id) { if (!state.projectId) return; if (id) localStorage.setItem(conversationStorageKey(), id); else localStorage.removeItem(conversationStorageKey()); }
function savedConversation(projectId = state.projectId) { if (!projectId) return null; try { return localStorage.getItem(conversationStorageKey(projectId)); } catch { return null; } }
function draftKey(tab = state.primaryTab || 'chat', projectId = state.projectId, conversationId = state.conversationId) { return `shall.v3.draft.${projectId || 'none'}.${conversationId || 'new'}.${tab}`; }
function writeDraftNow(text = $('#v3-input')?.value ?? '', tab = state.primaryTab || 'chat', projectId = state.projectId, conversationId = state.conversationId) { if (!tab) return; const key = draftKey(tab, projectId, conversationId); if (text.trim()) localStorage.setItem(key, text); else localStorage.removeItem(key); }
function saveDraft() {
  clearTimeout(state.draftTimer);
  // Capture the route values now: the timer must not write the text under a
  // later route if the owner switches experience/conversation within 250 ms.
  const tab = state.primaryTab || 'chat', projectId = state.projectId, conversationId = state.conversationId;
  state.draftTimer = setTimeout(() => { writeDraftNow($('#v3-input')?.value ?? '', tab, projectId, conversationId); }, 250);
}
function restoreDraft(tab = state.primaryTab || 'chat') {
  const ta = $('#v3-input'); if (!ta) return;
  ta.value = localStorage.getItem(draftKey(tab)) || ''; autosize();
}
function autosize() {
  const ta = $('#v3-input'); if (!ta) return; ta.style.height = 'auto'; ta.style.height = Math.min(210, Math.max(27, ta.scrollHeight)) + 'px';
}
const THEME_PREFERENCES = ['light', 'dark', 'system', 'midnight', 'high-contrast'];
function resolvePreferredTheme(preference) {
  if (preference === 'system') return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  return THEME_PREFERENCES.includes(preference) && preference !== 'system' ? preference : 'light';
}
function applyTheme(theme, { persist = true } = {}) {
  const preference = THEME_PREFERENCES.includes(theme) ? theme : 'light'; const value = resolvePreferredTheme(preference);
  document.documentElement.dataset.theme = value;
  document.documentElement.dataset.themePreference = preference;
  if (persist) localStorage.setItem('shall.v3.theme', preference);
  const meta = $('meta[name="theme-color"]'); if (meta) meta.setAttribute('content', value === 'midnight' ? '#0b1020' : value === 'high-contrast' ? '#000000' : value === 'dark' ? '#171512' : '#f6f2eb');
  syncQuickControls();
}
function initTheme() {
  const saved = localStorage.getItem('shall.v3.theme');
  applyTheme(saved && THEME_PREFERENCES.includes(saved) ? saved : (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
}
function currentLocale() { return document.documentElement.lang === 'ar' ? 'ar' : 'en'; }
function uiText(key, fallback) { return currentLocale() === 'ar' ? (UI_TEXT_AR[key] ?? fallback) : fallback; }
function viewMetaFor(view) { return currentLocale() === 'ar' ? (VIEW_META_AR[view] || VIEW_META[view] || VIEW_META.chat) : (VIEW_META[view] || VIEW_META.chat); }
function modeMetaFor(mode) { return currentLocale() === 'ar' ? (MODE_META_AR[mode] || MODE_META[mode]) : MODE_META[mode]; }
function translateStaticShell() {
  const isAr = currentLocale() === 'ar';
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    if (el.dataset.i18nOriginal == null) el.dataset.i18nOriginal = el.textContent;
    el.textContent = isAr ? (UI_TEXT_AR[el.dataset.i18n] ?? el.dataset.i18nOriginal) : el.dataset.i18nOriginal;
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    if (el.dataset.i18nPlaceholderOriginal == null) el.dataset.i18nPlaceholderOriginal = el.getAttribute('placeholder') ?? '';
    el.setAttribute('placeholder', isAr ? (UI_TEXT_AR[el.dataset.i18nPlaceholder] ?? el.dataset.i18nPlaceholderOriginal) : el.dataset.i18nPlaceholderOriginal);
  });
}
function localizeRenderedView() {
  const v = $('#v3-view'); if (!v) return;
  const h2 = v.querySelector('.view-inner .view-title-row h2');
  const p = v.querySelector('.view-inner .view-title-row p');
  if (currentLocale() === 'ar') {
    const meta = viewMetaFor(state.view);
    if (h2) h2.textContent = meta[0];
    if (p) p.textContent = meta[1];
    return;
  }
  // Switching back to English restores only the heading/description that the
  // Arabic switch itself replaced (a view with its own dynamic heading, such
  // as the Home greeting, is left untouched).
  const arabic = VIEW_META_AR[state.view];
  const english = VIEW_META[state.view];
  if (!arabic || !english) return;
  if (h2 && h2.textContent === arabic[0]) h2.textContent = english[0];
  if (p && p.textContent === arabic[1]) p.textContent = english[1];
}
function applyLocale(locale, { persist = false, rerender = true } = {}) {
  const next = locale === 'ar' ? 'ar' : 'en';
  document.documentElement.lang = next; document.documentElement.dir = next === 'ar' ? 'rtl' : 'ltr';
  if (persist) localStorage.setItem('shall.v3.locale', next);
  translateStaticShell();
  if (rerender) {
    renderHeader(); renderNav(); renderConversationList();
    if (state.view === 'settings') renderSettings();
    localizeRenderedView();
  }
  syncQuickControls();
}
// ---------------------------------------------------------------------------
// V6.5 unified sidebar — one model, one active destination
// ---------------------------------------------------------------------------
// The pure sidebarModel.js module owns the IA and derives active state from the
// single route (entry.active only when routesEqual(route, entry.route)). This
// block only renders that model and forwards its actions to navigateAction.
// Older VM harnesses strip the import and do not inject the module; every path
// here is feature-detected so they keep exercising the legacy strips.
let sidebarModuleReady = null;
let sidebarPreferences = null;
let sidebarFocusId = null;
let sidebarDrawerState = null;
let sidebarModel = null;
let sidebarOffsets = { pinned: 0, projects: 0, recents: 0 };
let sidebarUiListenersBound = false;

function sidebarModelAvailable() {
  if (sidebarModuleReady === null) {
    sidebarModuleReady = typeof createSidebarModel === 'function'
      && typeof resolveSidebarKey === 'function'
      && typeof sidebarDrawerReducer === 'function'
      && typeof readSidebarPreferences === 'function';
  }
  return sidebarModuleReady;
}

function initSidebarState() {
  if (!sidebarModelAvailable() || sidebarPreferences) return;
  let prefs = readSidebarPreferences(localStorage);
  try {
    // One collapse flag: migrate the legacy boolean once, then drop it.
    if (localStorage.getItem(SIDEBAR_PREFERENCES_KEY) == null && localStorage.getItem('shall.v3.collapsed') === '1') {
      prefs = setSidebarRailCollapsed(prefs, true);
      writeSidebarPreferences(localStorage, prefs);
    }
    localStorage.removeItem('shall.v3.collapsed');
  } catch { /* storage is a reload convenience mirror only */ }
  sidebarPreferences = prefs;
  sidebarDrawerState = createSidebarDrawerState({ width: innerWidth });
  sidebarFocusId = null;
  sidebarOffsets = { pinned: 0, projects: 0, recents: 0 };
}

function ensureSidebarUi() {
  if (!sidebarModelAvailable()) return;
  initSidebarState();
  const sidebar = $('#v3-sidebar'); if (!sidebar) return;
  if (sidebar.classList && typeof sidebar.classList.add === 'function') sidebar.classList.add('sidebar-model');
  // The legacy strips are superseded by the grouped model. Remove them so no
  // second DOM strip can set aria-current (CSS also hides any leftover shell
  // wrapper whose id is not in the model).
  for (const sel of ['#v3-primary-tabs', '#v3-new-chat', '#v3-search-open', '#v3-nav', '#v3-projects', '#v3-conversations']) {
    const el = $(sel);
    if (el && typeof el.remove === 'function') { try { el.remove(); } catch { /* detached */ } }
  }
  let host = $('#v3-sidebar-groups');
  if (!host) {
    host = document.createElement('div');
    host.id = 'v3-sidebar-groups'; host.className = 'sidebar-groups';
    host.setAttribute('data-sidebar-model', 'v1');
    if (typeof sidebar.appendChild === 'function') sidebar.appendChild(host);
  }
  let footer = $('#v3-sidebar-footer');
  if (!footer) {
    footer = document.createElement('div');
    footer.id = 'v3-sidebar-footer'; footer.className = 'side-foot sidebar-account';
    footer.setAttribute('role', 'contentinfo'); footer.setAttribute('aria-label', 'Account');
    if (typeof sidebar.appendChild === 'function') sidebar.appendChild(footer);
  }
  if (!sidebarUiListenersBound) {
    sidebarUiListenersBound = true;
    if (typeof sidebar.addEventListener === 'function') {
      sidebar.addEventListener('click', handleSidebarClick);
      sidebar.addEventListener('change', handleSidebarChange);
      sidebar.addEventListener('keydown', handleSidebarKeydown);
      sidebar.addEventListener('focusin', handleSidebarFocusIn);
    }
    window.addEventListener('resize', handleSidebarResize);
  }
  const bottom = $('#v3-bottom');
  if (bottom) {
    bottom.hidden = true; bottom.setAttribute('aria-hidden', 'true');
    try { bottom.innerHTML = ''; } catch { /* detached */ }
  }
}

function accountFooterHost() {
  if (sidebarModelAvailable()) {
    const footer = $('#v3-sidebar-footer'); if (footer) return footer;
  }
  return $('.side-foot');
}

function sidebarCounts() {
  const q = state.queueCounts || {};
  const queueCount = (Number(q.running) || 0) + (Number(q.queued) || 0) + (Number(q.waiting) || 0);
  const progressAll = Number(state.progressCounts && state.progressCounts.all);
  return {
    goals: Array.isArray(state.goals) ? state.goals.length : 0,
    queue: queueCount || (Array.isArray(state.queueItems) ? state.queueItems.length : 0),
    backlog: Array.isArray(state.backlogItems) ? state.backlogItems.length : 0,
    progress: Number.isFinite(progressAll) && state.progressCounts && state.progressCounts.all !== undefined ? progressAll : (state.progress ? state.progress.length : 0),
    needsAction: Number(state.actionCounts) || 0,
  };
}

function sidebarInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function sidebarAccountInput() {
  const a = state.auth || {};
  if (a.phase === 'signed_in' && a.user) {
    const name = a.user.name || a.user.email || 'Account';
    return { signedIn: true, name, email: a.user.email || '', initials: sidebarInitials(name) };
  }
  let label = 'Sign in';
  try { label = accountFooterCopy().title || 'Sign in'; } catch { /* fall back */ }
  return { signedIn: false, label };
}

const SIDEBAR_ICONS = {
  'mode:chat': '◌', 'mode:code': '⌘', 'mode:game': '✦',
  'quick:new': '＋', 'quick:search': '⌕',
  'work:goals': '◎', 'work:queue': '↥', 'work:backlog': '☰', 'work:progress': '◔', 'work:needsAction': '◉',
  'tool:agents': '◇', 'tool:plugins': '⬡', 'tool:automations': '◷', 'tool:knowledge': '▤', 'tool:artifacts': '▣',
  'modeView:code-files': '▢', 'modeView:code-changes': '⇄', 'modeView:code-tests': '✓',
  'modeView:game-overview': '◈', 'modeView:game-gdd': '▤', 'modeView:game-assets': '✧',
  'modeView:game-builds': '▣', 'modeView:game-play': '▶', 'modeView:game-workforce': '☺',
};
function sidebarIconFor(entry) {
  if (SIDEBAR_ICONS[entry.id]) return SIDEBAR_ICONS[entry.id];
  if (entry.kind === 'conversation') return entry.pinned ? '◆' : '▤';
  if (entry.kind === 'project') return '▸';
  if (entry.kind === 'mode' || entry.kind === 'modeView') return '◇';
  if (entry.kind === 'tool') return '⬡';
  if (entry.kind === 'work') return '•';
  if (entry.kind === 'quickAction') return '·';
  if (entry.kind === 'account') return '◍';
  return '•';
}

function sidebarEntryById(id) {
  if (!sidebarModel || typeof id !== 'string') return null;
  return sidebarModel.entries.find((entry) => entry.id === id) || null;
}

function sidebarShortcutText(shortcut) {
  if (!shortcut || !shortcut.key) return '';
  return `${shortcut.mod ? '⌘' : ''}${String(shortcut.key).toUpperCase()}`;
}

function renderSidebarEntryHtml(entry) {
  const icon = sidebarIconFor(entry);
  const current = entry.ariaCurrent ? ` aria-current="${esc(entry.ariaCurrent)}"` : '';
  const view = entry.view ? ` data-view="${esc(entry.view)}"` : '';
  const kind = entry.kind ? ` data-sidebar-kind="${esc(entry.kind)}"` : '';
  const command = entry.command ? ` data-sidebar-command="${esc(entry.command)}"` : '';
  const primary = entry.kind === 'mode' ? ` data-primary-tab="${esc(entry.experience || '')}"` : '';
  const badge = entry.badge
    ? `<span class="sidebar-count badge neutral" aria-hidden="true">${esc(entry.badge.text)}</span><span class="sr-only">${esc(entry.badge.ariaLabel)}</span>`
    : '';
  const shortcut = entry.shortcut ? `<kbd class="sidebar-shortcut" aria-hidden="true">${esc(sidebarShortcutText(entry.shortcut))}</kbd>` : '';
  const label = `<span class="sidebar-entry-icon" aria-hidden="true">${icon}</span><span class="sidebar-label">${esc(entry.label)}</span>`;
  const button = `<button type="button" class="sidebar-entry${entry.kind === 'mode' ? ' sidebar-mode' : ''}${entry.active ? ' active' : ''}" data-sidebar-id="${esc(entry.id)}"${kind}${view}${command}${primary} aria-label="${esc(entry.accessibleLabel || entry.label)}" title="${esc(entry.accessibleLabel || entry.label)}" tabindex="${entry.tabIndex}"${current}${entry.disabled ? ' disabled' : ''}>${label}${badge}${shortcut}</button>`;
  if (entry.kind === 'conversation') {
    return `<div class="sidebar-conversation-row${entry.active ? ' active' : ''}">${button}<button type="button" class="conv-more sidebar-conversation-more" data-sidebar-conversation-menu="${esc(entry.conversationId || '')}" aria-label="${esc(uiText('conversationActions', 'Conversation actions'))}">···</button></div>`;
  }
  return button;
}

function renderSidebarContextHtml(group) {
  const fields = (group.items || []).map((entry) => {
    const selectId = entry.kind === 'workspaceSelect' ? 'v3-sidebar-workspace' : 'v3-sidebar-project';
    const options = (entry.options || []).map((option) => `<option value="${esc(option.value)}"${option.current ? ' selected' : ''}${option.disabled ? ' disabled' : ''}>${esc(option.label)}</option>`).join('');
    return `<div class="sidebar-context-field"><label class="sr-only" for="${selectId}">${esc(entry.accessibleLabel || entry.label)}</label><select id="${selectId}" class="soft-select sidebar-select" data-sidebar-select="${esc(entry.id)}" aria-label="${esc(entry.accessibleLabel || entry.label)}" tabindex="${entry.tabIndex}"${entry.disabled ? ' disabled' : ''}>${options}</select></div>`;
  }).join('');
  return `<section class="sidebar-group sidebar-context" data-sidebar-group="context" role="region" aria-labelledby="sidebar-heading-context"><h2 class="sr-only" id="sidebar-heading-context">${esc(group.label)}</h2>${fields}</section>`;
}

function renderSidebarModesHtml(group) {
  const buttons = (group.items || []).map((entry) => renderSidebarEntryHtml(entry)).join('');
  return `<nav class="sidebar-group sidebar-modes" data-sidebar-group="modes" aria-label="${esc(group.ariaLabel || group.label)}"><h2 class="sr-only" id="sidebar-heading-modes">${esc(group.label)}</h2>${buttons}</nav>`;
}

function renderSidebarQuickHtml(group) {
  const buttons = (group.items || []).map((entry) => renderSidebarEntryHtml(entry)).join('');
  return `<div class="sidebar-group sidebar-quick" data-sidebar-group="quickActions" role="group" aria-label="${esc(group.ariaLabel || group.label)}"><h2 class="sr-only" id="sidebar-heading-quickActions">${esc(group.label)}</h2>${buttons}</div>`;
}

function renderSidebarSectionHtml(group) {
  const headingId = group.headingId || `sidebar-heading-${group.id}`;
  const toggle = group.toggle;
  const toggleHtml = toggle
    ? `<button type="button" class="sidebar-group-toggle" data-sidebar-toggle="${esc(group.id)}" aria-expanded="${esc(toggle.ariaExpanded)}" aria-controls="${esc(toggle.ariaControls)}" aria-label="${esc(toggle.accessibleLabel)}" tabindex="${toggle.tabIndex}"><span class="sidebar-group-title">${esc(group.label)}</span><span class="sidebar-chevron" aria-hidden="true">▾</span></button>`
    : `<span class="sidebar-group-title">${esc(group.label)}</span>`;
  const items = (group.items || []).map((entry) => renderSidebarEntryHtml(entry)).join('');
  const empty = group.empty && group.emptyMessage ? `<div class="sidebar-empty muted small">${esc(group.emptyMessage)}</div>` : '';
  const list = group.list;
  const more = list && list.nextOffset != null
    ? `<button type="button" class="sidebar-list-more" data-sidebar-more="${esc(group.id)}">${esc(uiText('sidebarShowMore', 'Show more'))} <span class="muted">(${Math.max(0, (group.total || 0) - (list.end || 0))} ${esc(uiText('sidebarLeft', 'left'))})</span></button>`
    : '';
  const less = list && list.previousOffset != null
    ? `<button type="button" class="sidebar-list-more" data-sidebar-less="${esc(group.id)}">${esc(uiText('sidebarShowEarlier', 'Show earlier'))}</button>`
    : '';
  const body = `<div class="sidebar-group-items" id="${esc(toggle ? toggle.ariaControls : `sidebar-section-${group.id}`)}"${group.collapsed ? ' hidden' : ''}>${items}${empty}${less}${more}</div>`;
  return `<section class="sidebar-group sidebar-group-${esc(group.id)}" data-sidebar-group="${esc(group.id)}" role="${esc(group.role || 'navigation')}" aria-labelledby="${esc(headingId)}"><h2 class="sidebar-group-heading" id="${esc(headingId)}">${toggleHtml}</h2>${body}</section>`;
}

function renderSidebarGroupsHtml(model) {
  const parts = [];
  for (const group of model.groups) {
    if (group.id === 'brand' || group.id === 'account' || group.hidden) continue;
    if (group.id === 'context') parts.push(renderSidebarContextHtml(group));
    else if (group.id === 'modes') parts.push(renderSidebarModesHtml(group));
    else if (group.id === 'quickActions') parts.push(renderSidebarQuickHtml(group));
    else parts.push(renderSidebarSectionHtml(group));
  }
  return parts.join('');
}

function syncSidebarChrome(model) {
  const app = $('#v3-app');
  if (app) {
    app.classList.toggle('collapsed', Boolean(model.rail.collapsed));
    app.classList.toggle('sidebar-open', Boolean(model.drawer.open));
  }
  const sidebar = $('#v3-sidebar');
  if (sidebar) {
    sidebar.setAttribute('aria-label', model.drawer.ariaLabel || 'Workspace navigation');
    sidebar.setAttribute('dir', model.dir || 'ltr');
    sidebar.setAttribute('lang', model.locale || 'en');
  }
  const collapse = $('#v3-collapse');
  if (collapse) {
    collapse.setAttribute('aria-label', `${model.rail.label} (⇤)`);
    collapse.setAttribute('title', `${model.rail.label} (⌘B)`);
    collapse.setAttribute('aria-expanded', model.rail.ariaExpanded);
    collapse.setAttribute('aria-controls', model.rail.controlsId);
  }
  const menu = $('#v3-menu');
  if (menu) {
    menu.setAttribute('aria-expanded', model.drawer.trigger.ariaExpanded);
    menu.setAttribute('aria-label', model.drawer.trigger.ariaLabel);
    menu.setAttribute('aria-controls', model.drawer.trigger.controlsId);
  }
  const scrim = $('#v3-scrim'); if (scrim) scrim.hidden = model.drawer.scrimHidden;
  const main = $('#v3-main');
  if (main) {
    if (model.drawer.mainInert) { main.setAttribute('inert', ''); main.setAttribute('aria-hidden', 'true'); }
    else { main.removeAttribute('inert'); main.removeAttribute('aria-hidden'); }
  }
  if (document.body && document.body.style) document.body.style.overflow = model.drawer.bodyScrollLocked ? 'hidden' : '';
  const brand = model.entries.find((entry) => entry.id === 'brand');
  if (brand) {
    const anchor = document.querySelector('#v3-sidebar .brand');
    if (anchor) {
      anchor.setAttribute('href', brand.href || '/v3');
      anchor.setAttribute('aria-label', brand.label || brand.accessibleLabel || 'Shall Control Center');
      anchor.setAttribute('data-sidebar-id', 'brand');
      anchor.setAttribute('tabindex', String(brand.tabIndex));
    }
  }
  const account = model.entries.find((entry) => entry.id === 'account');
  const accountButton = $('#v3-account-button');
  if (account && accountButton) {
    accountButton.setAttribute('data-sidebar-id', 'account');
    accountButton.setAttribute('tabindex', String(account.tabIndex));
  }
}

function renderSidebarModel(focusOverride = null) {
  if (!sidebarModelAvailable() || !nav) return null;
  const host = $('#v3-sidebar-groups'); if (!host) return null;
  if (!sidebarDrawerState) sidebarDrawerState = createSidebarDrawerState({ width: innerWidth });
  // Keep the drawer viewport honest even if a resize event was missed.
  const resized = sidebarDrawerReducer(sidebarDrawerState, { type: 'setViewport', width: innerWidth });
  if (resized !== sidebarDrawerState) sidebarDrawerState = resized;
  const activeBefore = document.activeElement;
  const activeId = sidebarIdForElement(activeBefore);
  if (focusOverride) sidebarFocusId = focusOverride;
  else if (activeId) sidebarFocusId = activeId;
  const model = createSidebarModel({
    route: nav.route,
    workspaces: state.workspaces,
    projects: state.projects,
    conversations: state.conversations,
    counts: sidebarCounts(),
    preferences: sidebarPreferences,
    account: sidebarAccountInput(),
    locale: currentLocale(),
    viewport: sidebarDrawerState ? sidebarDrawerState.viewport : undefined,
    drawerOpen: Boolean(sidebarDrawerState && sidebarDrawerState.open),
    focusId: sidebarFocusId || null,
    offsets: sidebarOffsets,
  });
  sidebarModel = model;
  if (sidebarFocusId && !model.focusOrder.includes(sidebarFocusId)) sidebarFocusId = model.rovingId;
  host.innerHTML = renderSidebarGroupsHtml(model);
  if (typeof host.setAttribute === 'function') {
    host.setAttribute('dir', model.dir || 'ltr');
    host.setAttribute('lang', model.locale || 'en');
  }
  syncSidebarChrome(model);
  const restoreId = focusOverride || activeId;
  if (restoreId && (focusOverride || (activeBefore && typeof activeBefore.closest === 'function' && activeBefore.closest('#v3-sidebar')))) {
    focusSidebarTarget(restoreId);
  }
  if (sidebarDrawerState && sidebarDrawerState.focusRequest) applySidebarFocusRequest();
  return model;
}

function sidebarIdForElement(el) {
  if (!el) return null;
  let node = el;
  const d0 = node.dataset || {};
  if (!d0.sidebarId && !d0.sidebarToggle && !d0.sidebarSelect && typeof node.closest === 'function') {
    const holder = node.closest('[data-sidebar-id],[data-sidebar-toggle],[data-sidebar-select]');
    if (holder) node = holder;
  }
  const d = node.dataset || {};
  if (d.sidebarId) return d.sidebarId;
  if (d.sidebarToggle) return `toggle:${d.sidebarToggle}`;
  if (d.sidebarSelect) return d.sidebarSelect;
  return null;
}

function sidebarFocusElement(id) {
  if (!id) return null;
  if (typeof document.querySelectorAll === 'function') {
    for (const el of $$('#v3-sidebar [data-sidebar-id], #v3-sidebar [data-sidebar-toggle], #v3-sidebar [data-sidebar-select]')) {
      if (sidebarIdForElement(el) === id) return el;
    }
  }
  if (id === 'brand') { const anchor = document.querySelector('#v3-sidebar .brand'); if (anchor) return anchor; }
  if (id === 'account') { const button = $('#v3-account-button'); if (button) return button; }
  return null;
}

function focusSidebarTarget(id) {
  const el = sidebarFocusElement(id);
  if (el && typeof el.focus === 'function') {
    try { el.focus({ preventScroll: true }); } catch { try { el.focus(); } catch { /* focus best effort */ } }
  }
}

function applySidebarRoving(focusId) {
  if (typeof document.querySelectorAll !== 'function') return;
  for (const el of $$('#v3-sidebar [data-sidebar-id], #v3-sidebar [data-sidebar-toggle], #v3-sidebar [data-sidebar-select]')) {
    const id = sidebarIdForElement(el);
    if (!id) continue;
    el.setAttribute('tabindex', id === focusId ? '0' : '-1');
  }
  if (focusId === 'brand') { const anchor = document.querySelector('#v3-sidebar .brand'); if (anchor) anchor.setAttribute('tabindex', '0'); }
}

function sidebarAvailableFocusIds() {
  const ids = [];
  if ($('#v3-menu')) ids.push('v3-menu');
  if ($('#v3-view-title')) ids.push('v3-view-title');
  if (sidebarModel && sidebarDrawerState && (sidebarDrawerState.viewport === 'desktop' || sidebarDrawerState.open)) ids.push(...sidebarModel.focusOrder);
  return ids;
}

function focusElementById(id) {
  if (!id) return;
  if (id === 'v3-menu' || id === 'v3-view-title') {
    const el = $(`#${id}`); if (el && typeof el.focus === 'function') el.focus();
    return;
  }
  focusSidebarTarget(id);
}

function applySidebarFocusRequest() {
  if (!sidebarDrawerState || !sidebarDrawerState.focusRequest) return;
  const revision = sidebarDrawerState.focusRequest.revision;
  const resolved = resolveSidebarDrawerFocus(sidebarDrawerState, sidebarAvailableFocusIds());
  if (resolved) {
    focusElementById(resolved.focusId);
    if (resolved.restoreScroll) {
      const host = $('#v3-sidebar-groups');
      if (host && typeof host.scrollTop === 'number') host.scrollTop = resolved.scrollTop;
    }
  }
  sidebarDrawerState = sidebarDrawerReducer(sidebarDrawerState, { type: 'focusConsumed', revision });
}

function handleSidebarFocusIn(e) {
  const id = sidebarIdForElement(e && e.target);
  if (id) sidebarFocusId = id;
}

async function runSidebarQuickAction(entry) {
  const command = entry && entry.command;
  if (command === 'newChat') { await newChat(); return; }
  if (command === 'openSearch') { openPalette(); return; }
  if (command === 'newCodeTask') {
    if (state.view !== 'code') await navigateAction({ type: 'navigate', experience: 'code', view: 'code', source: 'sidebar-quick' });
    const input = $('#v3-input'); if (input && typeof input.focus === 'function') input.focus();
    toast('Describe the code task, then send it to schedule the work.');
    return;
  }
  if (command === 'newGameProject') {
    if (!state.projectId) { toast('Choose an explicit project first.'); return; }
    openGameNewModal();
  }
}

async function activateSidebarEntry(id) {
  if (!sidebarModel || typeof id !== 'string') return null;
  if (id === 'account') { toggleAccountMenu(); return null; }
  const entry = sidebarEntryById(id);
  if (!entry) return null;
  if (entry.kind === 'quickAction') { await runSidebarQuickAction(entry); return null; }
  if (entry.kind === 'mode') {
    const result = await navigateAction(entry.action);
    if (!result) return result;
    // w68: a shared panel keeps the experience current. Clicking that same
    // mode must still return to its home view (switchExperience alone no-ops).
    if (!result.changed && state.primaryTab === entry.experience && !EXPERIENCE_IDS.includes(state.view)) {
      await navigateAction({ type: 'navigate', experience: entry.experience, view: entry.view, source: 'sidebar' });
    }
    return result;
  }
  if (entry.action && typeof entry.action.type === 'string') return navigateAction(entry.action);
  return null;
}

function toggleSidebarSection(groupId) {
  if (!sidebarModelAvailable() || !sidebarPreferences) return;
  sidebarPreferences = toggleSidebarGroup(sidebarPreferences, groupId);
  writeSidebarPreferences(localStorage, sidebarPreferences);
  sidebarFocusId = `toggle:${groupId}`;
  renderSidebarModel(sidebarFocusId);
  focusSidebarTarget(sidebarFocusId);
}

function toggleSidebarRail() {
  if (!sidebarModelAvailable() || !sidebarPreferences) return;
  sidebarPreferences = setSidebarRailCollapsed(sidebarPreferences, !sidebarPreferences.railCollapsed);
  writeSidebarPreferences(localStorage, sidebarPreferences);
  renderSidebarModel();
  const collapse = $('#v3-collapse'); if (collapse && typeof collapse.focus === 'function') collapse.focus();
}

function handleSidebarClick(e) {
  if (!sidebarModel || !e) return;
  const target = e.target; if (!target || typeof target.closest !== 'function') return;
  const conversationMenu = target.closest('[data-sidebar-conversation-menu]');
  if (conversationMenu) { openConversationMenu(conversationMenu.dataset.sidebarConversationMenu); return; }
  const more = target.closest('[data-sidebar-more]');
  if (more) {
    const group = sidebarModel.groups.find((candidate) => candidate.id === more.dataset.sidebarMore);
    if (group && group.list && group.list.nextOffset != null) { sidebarOffsets[group.id] = group.list.nextOffset; renderSidebarModel(); }
    return;
  }
  const less = target.closest('[data-sidebar-less]');
  if (less) {
    const group = sidebarModel.groups.find((candidate) => candidate.id === less.dataset.sidebarLess);
    if (group && group.list && group.list.previousOffset != null) { sidebarOffsets[group.id] = group.list.previousOffset; renderSidebarModel(); }
    return;
  }
  const toggle = target.closest('[data-sidebar-toggle]');
  if (toggle) { toggleSidebarSection(toggle.dataset.sidebarToggle); return; }
  const control = target.closest('[data-sidebar-id]');
  if (control && String(control.tagName || '').toUpperCase() !== 'SELECT') activateSidebarEntry(control.dataset.sidebarId);
}

async function handleSidebarChange(e) {
  const target = e && e.target;
  if (!target || !target.dataset || !target.dataset.sidebarSelect) return;
  const entry = sidebarEntryById(target.dataset.sidebarSelect);
  if (!entry) return;
  const option = (entry.options || []).find((candidate) => String(candidate.value) === String(target.value));
  if (!option || !option.action) { renderSidebarModel(); return; }
  const result = await navigateAction(option.action);
  if (!result) renderSidebarModel();
}

function handleSidebarKeydown(e) {
  if (!sidebarModelAvailable() || !sidebarModel || !e) return;
  const target = e.target;
  const tag = target && target.tagName ? String(target.tagName).toUpperCase() : '';
  if (tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const currentId = sidebarIdForElement(target);
  const result = resolveSidebarKey(sidebarModel, currentId, e.key, { rtl: Boolean(document.documentElement && document.documentElement.dir === 'rtl') });
  if (!result || !result.handled) return;
  if (result.dismiss) {
    if (sidebarDrawerState && sidebarDrawerState.open) { e.preventDefault?.(); e.stopPropagation?.(); closeSidebar('dismiss'); }
    return;
  }
  const activationKey = e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar' || e.key === 'Space';
  // Native buttons/links own Enter and Space: the browser synthesises a click
  // that reaches the delegated handler; calling click() here would double-fire.
  if (activationKey && (tag === 'BUTTON' || tag === 'A')) return;
  e.preventDefault?.();
  if (result.toggleGroup) { toggleSidebarSection(result.toggleGroup); return; }
  if (result.activate) { const el = sidebarFocusElement(currentId); if (el && typeof el.click === 'function') el.click(); return; }
  if (result.focusId) {
    sidebarFocusId = result.focusId;
    applySidebarRoving(result.focusId);
    focusSidebarTarget(result.focusId);
  }
}

function handleSidebarResize() {
  if (!sidebarModelAvailable() || !sidebarDrawerState) return;
  const before = sidebarDrawerState;
  sidebarDrawerState = sidebarDrawerReducer(before, { type: 'setViewport', width: innerWidth });
  if (sidebarDrawerState !== before) renderSidebarModel();
}

function openSidebar() {
  if (sidebarModelAvailable()) {
    if (!sidebarDrawerState) sidebarDrawerState = createSidebarDrawerState({ width: innerWidth });
    const before = sidebarDrawerState;
    const host = $('#v3-sidebar-groups');
    sidebarDrawerState = sidebarDrawerReducer(before, {
      type: 'open', entryId: sidebarFocusId || null, triggerId: 'v3-menu',
      fallbackId: 'v3-view-title', scrollTop: host && Number.isFinite(Number(host.scrollTop)) ? Number(host.scrollTop) : 0,
    });
    if (sidebarDrawerState === before) return;
    renderSidebarModel();
    const first = sidebarModel && sidebarModel.focusOrder.find((id) => sidebarFocusElement(id));
    if (first) { sidebarFocusId = first; focusSidebarTarget(first); }
    return;
  }
  $('#v3-app').classList.add('sidebar-open'); $('#v3-scrim').hidden = false;
}

function closeSidebar(reason = 'dismiss') {
  if (sidebarModelAvailable()) {
    if (sidebarDrawerState && sidebarDrawerState.open) {
      sidebarDrawerState = sidebarDrawerReducer(sidebarDrawerState, { type: reason === 'navigate' ? 'navigate' : 'dismiss' });
      renderSidebarModel();
      return;
    }
    const app = $('#v3-app');
    if (app && app.classList && app.classList.contains('sidebar-open')) app.classList.remove('sidebar-open');
    const scrim = $('#v3-scrim'); if (scrim) scrim.hidden = true;
    return;
  }
  $('#v3-app').classList.remove('sidebar-open'); $('#v3-scrim').hidden = true;
}

// ---------------------------------------------------------------------------
// Boot / navigation — one authoritative experienceRoute state
// ---------------------------------------------------------------------------
const WORKSPACE_STORAGE_KEY = 'shall.v3.workspaceId';
const EXPERIENCE_IDS = ['chat', 'code', 'game'];

function readStored(key) { try { return localStorage.getItem(key); } catch { return null; } }
function storeValue(key, value) { try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* localStorage is only a reload convenience mirror */ } }
function iconForExperience(id) { return PRIMARY_TABS.find((t) => t.id === id)?.icon || '•'; }

// Build the explicit authorization context ONLY from data the runtime returned
// for explicit targets: GET /api/v1/workspaces + GET /api/v1/projects?workspaceId=
// + GET /api/v1/conversations?projectId=. Project ownership comes from the API's
// workspaceId; nothing is inferred from array order or from a previous choice.
function authorizationContextFor(workspaceId, projectId, projects, conversations) {
  return createAuthorizationContext({
    workspaces: state.workspaces.map((w) => ({ id: w.id, name: w.name ?? w.id })),
    projects: (projects || []).filter((p) => p && p.id && typeof p.workspaceId === 'string' && p.workspaceId === workspaceId)
      .map((p) => ({ id: p.id, workspaceId: p.workspaceId, name: p.name ?? p.id })),
    conversations: (conversations || []).filter((c) => c && c.id && c.projectId === projectId)
      .map((c) => ({ id: c.id, projectId: c.projectId, folder: c.folder ?? null })),
    views: Object.keys(VIEW_META),
  });
}
function rebuildNavContext() {
  navContext = nav ? authorizationContextFor(nav.route.workspaceId, nav.route.projectId, state.projects, state.conversations) : null;
  return navContext;
}
function isWorkspaceAuthorized(id) { return Boolean(id) && state.workspaces.some((w) => w.id === id); }

async function loadWorkspaces() {
  try {
    const data = await api('/api/v1/workspaces');
    state.workspaces = (data.workspaces || []).filter((w) => w && typeof w.id === 'string' && w.id);
    state.workspacesError = null;
  } catch (error) {
    state.workspaces = [];
    state.workspacesError = 'Could not load workspaces: ' + (error.message || 'unknown error');
  }
  return state.workspaces;
}
async function fetchProjectsForWorkspace(workspaceId) {
  // Always explicit: never the legacy unfiltered project list.
  const data = await api(`/api/v1/projects?workspaceId=${encodeURIComponent(workspaceId)}`);
  return (data.projects || data || []).filter((p) => p && p.id && p.workspaceId === workspaceId);
}
async function loadProjectsForWorkspace(workspaceId) {
  if (!workspaceId) { state.projects = []; state.projectsWorkspaceId = null; return state.projects; }
  try {
    state.projects = await fetchProjectsForWorkspace(workspaceId);
    state.projectsError = null;
  } catch (error) {
    state.projects = [];
    state.projectsError = 'Could not load projects: ' + (error.message || 'unknown error');
  }
  state.projectsWorkspaceId = workspaceId;
  return state.projects;
}
async function fetchConversationsForProject(projectId) {
  if (!projectId) return [];
  const data = await api(`/api/v1/conversations?projectId=${encodeURIComponent(projectId)}`);
  return data.conversations || [];
}
async function loadConversations(projectId = state.projectId) {
  if (!projectId) { state.conversations = []; renderConversationList(); return; }
  try { state.conversations = await fetchConversationsForProject(projectId); }
  catch { state.conversations = []; }
  // The authorized conversation list is part of the route context: rebuild it
  // after every refresh so a just-created conversation can be adopted by
  // navigateAction (and an archived one can no longer be validated).
  if (nav) rebuildNavContext();
  renderConversationList();
}
async function loadProjects() {
  if (!nav) return;
  await loadProjectsForWorkspace(state.workspaceId);
  rebuildNavContext();
  renderProjectLists(); renderWorkspacePicker();
}
function renderWorkspacePicker() {
  if (!authContentAllowed()) return;
  if (sidebarModelAvailable()) return;
  const sel = $('#v3-workspace-select'); if (!sel) return;
  if (!state.workspaces.length) {
    sel.innerHTML = '<option value="">No workspace available</option>';
    sel.disabled = true; sel.value = '';
  } else {
    sel.disabled = false;
    sel.innerHTML = (state.workspaceId ? '' : '<option value="">Choose a workspace…</option>')
      + state.workspaces.map((w) => `<option value="${esc(w.id)}">${esc(w.name || w.id)}</option>`).join('');
    sel.value = state.workspaceId || '';
  }
  const status = $('#v3-workspace-status');
  if (status) status.textContent = state.workspacesError || state.projectsError || '';
}
function renderProjectLists() {
  if (!authContentAllowed()) return;
  const sel = $('#v3-project-select');
  if (sel) {
    sel.innerHTML = `<option value="">${esc(uiText('allProjects', 'All projects'))}</option>` + state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    sel.value = state.projectId || '';
  }
  if (sidebarModelAvailable()) { renderSidebarModel(); return; }
  if (!sel) return;
  const list = $('#v3-projects');
  if (list) list.innerHTML = state.projects.map((p) => `<button class="project-item ${p.id === state.projectId ? 'active' : ''}" data-project-id="${esc(p.id)}"><span class="project-dot" aria-hidden="true"></span><span>${esc(p.name)}</span></button>`).join('') || '<div class="muted small" style="padding:6px 8px;">No projects in this workspace</div>';
}
function renderHeader() {
  if (!authContentAllowed()) return;
  const meta = viewMetaFor(state.view);
  $('#v3-view-title').textContent = meta[0];
  $('#v3-view-subtitle').textContent = meta[1];
  $('#v3-project-select').value = state.projectId || '';
  const modeSelect = $('#v3-mode-select'); if (modeSelect) modeSelect.value = state.mode;
  const sidebar = $('#v3-sidebar');
  if (sidebar && nav && !sidebarModelAvailable()) sidebar.setAttribute('aria-label', selectAccessibleLabels(nav, navContext).sidebarLandmark);
  renderWorkspacePicker();
  renderHeaderExperienceTabs();
}
function renderPrimaryTabs() {
  if (!authContentAllowed()) return;
  if (sidebarModelAvailable()) return;
  const el = $('#v3-primary-tabs'); if (!el) return;
  if (!nav) { el.innerHTML = ''; return; }
  const labels = selectAccessibleLabels(nav, navContext);
  el.setAttribute('aria-label', labels.experienceLandmark);
  el.innerHTML = selectExperienceTabs(nav).map((tab) => {
    const label = currentLocale() === 'ar' ? (PRIMARY_LABELS_AR[tab.id] ?? tab.label) : tab.label;
    const accessible = currentLocale() === 'ar' ? label : tab.accessibleLabel;
    return `<button type="button" class="primary-tab${tab.active ? ' active' : ''}" data-primary-tab="${esc(tab.id)}" data-experience="${esc(tab.id)}"${tab.ariaCurrent ? ` aria-current="${tab.ariaCurrent}"` : ''} aria-label="${esc(accessible)}" title="${esc(tab.description)}"><span aria-hidden="true">${iconForExperience(tab.id)}</span><span>${esc(label)}</span></button>`;
  }).join('');
}
function renderHeaderExperienceTabs() {
  if (!authContentAllowed()) return;
  if (sidebarModelAvailable()) return;
  const el = $('#v3-header-tabs'); if (!el) return;
  if (!nav) { el.innerHTML = ''; return; }
  const labels = selectAccessibleLabels(nav, navContext);
  el.setAttribute('aria-label', labels.experienceLandmark);
  el.innerHTML = selectExperienceTabs(nav).map((tab) => {
    const label = currentLocale() === 'ar' ? (PRIMARY_LABELS_AR[tab.id] ?? tab.label) : tab.label;
    const accessible = currentLocale() === 'ar' ? label : tab.accessibleLabel;
    return `<button type="button" class="header-experience-tab${tab.active ? ' active' : ''}" data-primary-tab="${esc(tab.id)}"${tab.ariaCurrent ? ` aria-current="${tab.ariaCurrent}"` : ''} aria-label="${esc(accessible)}" title="${esc(tab.description)}"><span aria-hidden="true">${iconForExperience(tab.id)}</span><span class="header-experience-label">${esc(label)}</span></button>`;
  }).join('');
}
async function switchPrimaryTab(id) {
  if (!EXPERIENCE_IDS.includes(id) || !nav || state.primaryTab === id) return;
  await navigateAction({ type: 'switchExperience', experience: id, source: 'experience-tab' });
}
// A shared panel (Plugins, Settings, …) keeps the active experience tab
// highlighted. Clicking that tab there must still return to the experience:
// switchPrimaryTab alone no-ops when state.primaryTab already equals the id.
async function activatePrimaryTab(id) {
  if (!EXPERIENCE_IDS.includes(id) || !nav) return;
  if (state.primaryTab === id && !EXPERIENCE_IDS.includes(state.view)) {
    await navigateAction({ type: 'navigate', experience: id, view: id, source: 'experience-tab' });
    return;
  }
  await switchPrimaryTab(id);
}
function renderNav() {
  if (!authContentAllowed()) return;
  if (sidebarModelAvailable()) { renderSidebarModel(); return; }
  renderPrimaryTabs();
  renderHeaderExperienceTabs();
  const visible = MODE_VISIBLE[state.mode] ?? MODE_VISIBLE.simple;
  const navEl = $('#v3-nav'); if (!navEl) return;
  // Chat / Code / Game Studio are peers in the experience strip above. The
  // legacy "Chat" view row is filtered out there so the same destination is
  // not highlighted twice in the sidebar.
  navEl.innerHTML = NAV.filter((item) => visible.has(item.id) && !EXPERIENCE_IDS.includes(item.id)).map((item) => {
    const badge = item.badge === 'actions' && state.actionCounts > 0 ? `<span class="badge orange">${state.actionCounts}</span>` : '';
    const label = currentLocale() === 'ar' ? (NAV_LABELS_AR[item.id] ?? item.label) : item.label;
    return `<button class="${state.view === item.id ? 'active' : ''}" data-view="${item.id}" aria-current="${state.view === item.id ? 'page' : 'false'}"><span aria-hidden="true">${item.icon}</span><span>${esc(label)}</span>${badge}</button>`;
  }).join('');
  $$('#v3-bottom button').forEach((b) => {
    const view = b.dataset.view;
    const active = view === state.view || (view === 'more' && ['agents','plugins','artifacts','automations','remote','settings'].includes(state.view));
    b.classList.toggle('active', active);
  });
  const dot = $('#v3-bottom-action-dot'); if (dot) dot.hidden = state.actionCounts === 0;
}
async function changeMode(mode) {
  if (!MODE_META[mode]) return;
  state.mode = mode;
  localStorage.setItem('shall.v3.mode', mode);
  if (nav && !MODE_VISIBLE[mode].has(state.view)) await navigateAction({ type: 'navigate', experience: 'chat', view: 'chat', source: 'mode' });
  renderHeader(); renderNav();
  if (state.view === 'settings') renderSettings();
  toast('Experience mode: ' + modeMetaFor(mode).label + '. Conversation, project and tasks are unchanged.');
}
function renderConversationList() {
  if (!authContentAllowed()) return;
  if (sidebarModelAvailable()) { renderSidebarModel(); return; }
  const el = $('#v3-conversations');
  if (!el) return;
  if (!state.projectId) { el.innerHTML = '<div class="muted small" style="padding:6px 8px;">Choose a project to see conversations</div>'; return; }
  if (!state.conversations.length) { el.innerHTML = '<div class="muted small" style="padding:6px 8px;">No conversations yet</div>'; return; }
  el.innerHTML = state.conversations.map((c) => `<div class="conversation-item ${c.id === state.conversationId ? 'active' : ''}">
    <button class="conversation-main" data-open-conversation="${esc(c.id)}">${c.pinned ? '<span class="conv-pin" aria-label="Pinned">◆</span>' : ''}<span>${esc(c.title)}</span></button>
    <button class="conv-more" data-conversation-menu="${esc(c.id)}" aria-label="Conversation actions">···</button></div>`).join('');
}
async function selectProject(id) {
  if (!nav) return;
  state.messages = []; state.backlogSelected.clear();
  await navigateAction({ type: 'switchProject', projectId: id || null, source: 'project-picker' });
}
async function setView(view, { keepSidebar = false } = {}) {
  if (state.auth.locked) return;
  if (view === 'more') { openSidebar(); return; }
  if (!VIEW_META[view]) view = 'chat';
  if (state.auth.blocked) {
    if (view === 'settings') { await openAccountSettings(); return; }
    state.auth.screen = 'welcome'; state.auth.settingsOpen = false; renderAuthScreen(); return;
  }
  if (!nav) return;
  const result = await navigateAction({ type: 'navigate', view, source: keepSidebar ? 'sidebar' : 'view' });
  if (result && !result.changed) await loadCurrentView();
  if (!keepSidebar) closeSidebar('navigate');
}

function writeRouteUrl(route, mode = 'push') {
  try {
    const url = serializeRoute(route, { pathname: location.pathname });
    if (mode === 'replace') history.replaceState(null, '', url); else history.pushState(null, '', url);
  } catch { /* validated routes always serialize */ }
}
function persistRouteMirror() {
  if (!nav) return;
  storeValue(WORKSPACE_STORAGE_KEY, nav.route.workspaceId);
  storeValue('shall.v3.project', nav.route.projectId || null);
  storeValue('shall.v3.primaryTab', nav.route.experience);
}
function hideNavigationAlert() { const alert = $('#v3-nav-alert'); if (alert) { alert.hidden = true; alert.textContent = ''; } }
function showNavigationError(error) {
  const message = (error && (error.message || error.code)) || 'Navigation was rejected.';
  toast(message);
  const alert = $('#v3-nav-alert');
  if (alert) { alert.textContent = message; alert.hidden = false; }
  renderWorkspacePicker();
  renderPrimaryTabs(); renderHeaderExperienceTabs(); renderProjectLists();
}
function updateRouteStatus() {
  const el = $('#v3-route-status'); if (!el || !nav) return;
  el.textContent = selectAccessibleLabels(nav, navContext).currentLocation;
}

// Apply an accepted route to the rendered shell and load its view.
async function applyRouteChange(previous, next) {
  state.auth.settingsOpen = false;
  // A Settings filter is scoped to the Settings visit; leaving (or entering
  // anew) restores the full, unfiltered section list.
  if (next.view !== 'settings' || !previous || previous.view !== 'settings') settingsSearchQuery = '';
  // A Goal chosen for one prompt is never carried across a route/context change.
  state.goalSelectionId = null;
  clearTimeout(state.chatTimer); clearTimeout(state.progressTimer);
  if (!previous || previous.projectId !== next.projectId) {
    clearTimeout(state.queueTimer); state.queueTimer = null;
    state.projectRuns = []; state.queueItems = []; state.queueCounts = { running: 0, queued: 0, waiting: 0 };
    state.queueExpanded = new Set(); state.queueEdit = null; state.queueUndo = null; state.queueNotice = null; state.queueError = null;
    state.goals = []; state.goalsLoaded = false;
  }
  if (!previous || previous.projectId !== next.projectId || previous.workspaceId !== next.workspaceId) {
    sidebarOffsets = { pinned: 0, projects: 0, recents: 0 };
  }
  const view = next.view;
  const composer = $('#v3-composer-wrap'); if (composer) composer.hidden = !EXPERIENCE_IDS.includes(view);
  const viewEl = $('#v3-view');
  if (viewEl) viewEl.className = 'view' + (view === 'chat' ? ' chat-view' : (EXPERIENCE_IDS.includes(view) ? ' experience-view' : ''));
  closeSidebar('navigate');
  renderWorkspacePicker(); renderProjectLists(); renderHeader(); renderNav(); renderConversationList();
  updateRouteStatus();
  if (previous && previous.projectId !== next.projectId) await refreshPermissionState();
  await loadCurrentView();
  if (EXPERIENCE_IDS.includes(view)) restoreDraft(next.experience);
  if (EXPERIENCE_IDS.includes(view)) await refreshQueueContext();
  else { clearTimeout(state.queueTimer); state.queueTimer = null; renderQueueUi(); }
  renderConversationList();
  syncToolsForRoute();
}

// One dispatch path for sidebar/header/palette/keyboard/project/workspace/
// conversation navigation. Rejections leave the route untouched and surface
// state.lastError in an inline alert + toast (never a silent fallback).
async function navigateAction(action) {
  if (!nav || !navContext) return null;
  const before = nav;
  const next = navigationReducer(before, action, navContext);
  if (next.lastError) { showNavigationError(next.lastError); return null; }
  if (routesEqual(before.route, next.route)) { nav = next; hideNavigationAlert(); renderHeader(); renderNav(); return { changed: false }; }
  // Save the active composer text under the OLD route before the getters move.
  if (before.route.experience !== next.route.experience || before.route.projectId !== next.route.projectId || before.route.conversationId !== next.route.conversationId) {
    clearTimeout(state.draftTimer);
    writeDraftNow($('#v3-input')?.value ?? '', before.route.experience, before.route.projectId, before.route.conversationId);
  }
  const workspaceChanged = next.route.workspaceId !== before.route.workspaceId;
  if (workspaceChanged) {
    await loadProjectsForWorkspace(next.route.workspaceId);
    state.conversations = [];
  }
  if (next.route.projectId && (workspaceChanged || next.route.projectId !== before.route.projectId)) {
    await loadConversations(next.route.projectId);
  } else if (!next.route.projectId) {
    state.conversations = [];
  }
  nav = next;
  rebuildNavContext();
  persistRouteMirror();
  hideNavigationAlert();
  writeRouteUrl(next.route, action.history === 'replace' ? 'replace' : 'push');
  await applyRouteChange(before.route, next.route);
  return { changed: true };
}

// Browser Back/Forward: parse the URL, authorize it against freshly loaded
// explicit data, then adopt it through the reducer's `sync` action.
let popstateBusy = false;
async function handlePopState() {
  if (!nav || popstateBusy || !authContentAllowed()) return;
  popstateBusy = true;
  try {
    const before = nav;
    let route;
    try { route = parseRoute(location.href); }
    catch (error) { showNavigationError(error); writeRouteUrl(before.route, 'replace'); return; }
    if (!isWorkspaceAuthorized(route.workspaceId)) {
      showNavigationError({ code: 'workspace/unauthorized', message: `Workspace "${route.workspaceId}" is not available for this route. Your current workspace is unchanged.` });
      writeRouteUrl(before.route, 'replace'); return;
    }
    let projects = state.projects, projectsError = null;
    if (route.workspaceId !== before.route.workspaceId) {
      try { projects = await fetchProjectsForWorkspace(route.workspaceId); }
      catch (error) { projects = []; projectsError = 'Could not load projects: ' + (error.message || 'unknown error'); }
    }
    let conversations = [];
    if (route.projectId) {
      if (route.projectId === before.route.projectId && route.workspaceId === before.route.workspaceId) conversations = state.conversations;
      else { try { conversations = await fetchConversationsForProject(route.projectId); } catch { conversations = []; } }
    }
    const context = authorizationContextFor(route.workspaceId, route.projectId, projects, conversations);
    const next = navigationReducer(before, { type: 'sync', route }, context);
    if (next.lastError) { showNavigationError(next.lastError); writeRouteUrl(before.route, 'replace'); return; }
    if (before.route.experience !== next.route.experience || before.route.projectId !== next.route.projectId || before.route.conversationId !== next.route.conversationId) {
      clearTimeout(state.draftTimer);
      writeDraftNow($('#v3-input')?.value ?? '', before.route.experience, before.route.projectId, before.route.conversationId);
    }
    state.projects = projects;
    state.projectsWorkspaceId = route.workspaceId;
    state.projectsError = projectsError;
    state.conversations = conversations;
    nav = next; navContext = context;
    persistRouteMirror(); hideNavigationAlert();
    await applyRouteChange(before.route, next.route);
  } finally { popstateBusy = false; }
}

function ensureShellNavigation() {
  if (sidebarModelAvailable()) ensureSidebarUi();
  const sidebar = $('#v3-sidebar');
  if (!sidebarModelAvailable() && sidebar && !$('#v3-workspace-picker')) {
    const box = document.createElement('div');
    box.id = 'v3-workspace-picker'; box.className = 'side-section';
    box.innerHTML = '<label class="sr-only" for="v3-workspace-select">Switch workspace</label><select id="v3-workspace-select" class="soft-select" title="Switch workspace" aria-label="Switch workspace"></select><div id="v3-workspace-status" class="muted small" role="status" aria-live="polite"></div>';
    const anchor = $('#v3-primary-tabs');
    if (anchor && anchor.parentNode === sidebar) sidebar.insertBefore(box, anchor); else sidebar.insertBefore(box, sidebar.firstChild);
  }
  const header = $('#v3-header');
  if (!sidebarModelAvailable() && header && !$('#v3-header-tabs')) {
    const tabs = document.createElement('nav');
    tabs.id = 'v3-header-tabs'; tabs.className = 'header-experience-tabs'; tabs.setAttribute('aria-label', 'Primary experiences');
    const controls = header.querySelector('.topbar-controls');
    if (controls && controls.parentNode === header) header.insertBefore(tabs, controls); else header.appendChild(tabs);
  }
  const main = $('#v3-main');
  if (main && !$('#v3-nav-alert')) {
    const alert = document.createElement('div');
    alert.id = 'v3-nav-alert'; alert.className = 'v3-callout'; alert.setAttribute('role', 'alert'); alert.hidden = true;
    alert.style.cssText = 'margin:10px 22px 0;';
    const viewEl = $('#v3-view');
    if (viewEl && viewEl.parentNode === main) main.insertBefore(alert, viewEl); else main.appendChild(alert);
  }
  if (!$('#v3-route-status')) {
    const status = document.createElement('div');
    status.id = 'v3-route-status'; status.className = 'sr-only'; status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    document.body.appendChild(status);
  }
  if (!$('#v3-nav-style')) {
    const style = document.createElement('style'); style.id = 'v3-nav-style';
    style.textContent = [
      '#v3-header-tabs { display: none; align-items: center; gap: 3px; }',
      '#v3-header-tabs button { display: inline-flex; align-items: center; gap: 4px; padding: 5px 8px; border: 1px solid transparent; border-radius: 9px; background: transparent; color: var(--muted); font-size: 12px; font-weight: 600; line-height: 1.1; cursor: pointer; }',
      '#v3-header-tabs button.active { background: var(--surface); color: var(--text); border-color: var(--line-strong, var(--line)); }',
      '.v3-app.collapsed #v3-header-tabs { display: inline-flex; }',
      '@media (max-width: 980px) { #v3-header-tabs { display: inline-flex; } #v3-header-tabs button { padding: 4px 6px; } #v3-header-tabs .header-experience-label { display: none; } }',
      '#v3-workspace-picker .soft-select { width: 100%; }',
    ].join('\n');
    document.head.appendChild(style);
  }
}

function renderNavigationRecovery(error) {
  hideNavigationAlert();
  const code = (error && error.code) || 'route/invalid';
  const message = (error && error.message) || 'This route is not available.';
  const viewEl = $('#v3-view'); if (!viewEl) return;
  if (sidebarModelAvailable()) { const host = $('#v3-sidebar-groups'); if (host) host.innerHTML = ''; }
  const composer = $('#v3-composer-wrap'); if (composer) composer.hidden = true;
  viewEl.className = 'view';
  const chooser = state.workspaces.length
    ? `<div class="form-row" style="max-width:360px;margin:12px auto;"><label for="v3-recovery-workspace">Workspace</label><select class="select" id="v3-recovery-workspace">${state.workspaces.map((w) => `<option value="${esc(w.id)}">${esc(w.name || w.id)}</option>`).join('')}</select></div><button class="btn primary" id="v3-recovery-open">Open workspace</button>`
    : `<p class="muted small">${esc(state.workspacesError || 'No workspace is available yet. Create a workspace with POST /api/v1/workspaces, then reload.')}</p>`;
  viewEl.innerHTML = `<div class="view-inner"><div class="empty" role="alert">
    <h3>${code === 'workspace/required' ? 'Choose a workspace' : 'Route unavailable'}</h3>
    <p>${esc(message)}</p>
    <p class="muted small">Shall never substitutes another workspace or project. The requested route is kept exactly as written until you choose explicitly.</p>
    ${chooser}
    <div class="muted small" style="margin-top:10px;overflow-wrap:anywhere;">Requested: ${esc((location.pathname + location.search + location.hash).slice(0, 400))}</div>
  </div></div>`;
  const open = $('#v3-recovery-open');
  if (open) open.addEventListener('click', () => { const workspaceId = $('#v3-recovery-workspace')?.value; if (workspaceId) chooseWorkspaceExplicitly(workspaceId); });
  renderPrimaryTabs(); renderHeaderExperienceTabs(); renderWorkspacePicker(); renderProjectLists(); renderConversationList();
}

// Explicit workspace choice from the picker or the recovery chooser. This is
// the only place that starts a navigation state from an empty (no nav) boot.
async function chooseWorkspaceExplicitly(workspaceId) {
  if (!workspaceId || !isWorkspaceAuthorized(workspaceId)) return;
  if (nav) { await navigateAction({ type: 'switchWorkspace', workspaceId, source: 'workspace-picker' }); return; }
  const route = { workspaceId, experience: 'chat', view: 'chat', projectId: null, conversationId: null, folderId: null };
  history.replaceState(null, '', serializeRoute(route, { pathname: location.pathname }));
  await startNavigationWithRoute(route, { legacy: false });
}

async function startNavigationWithRoute(route, { legacy = false } = {}) {
  let candidate = { ...route };
  await loadProjectsForWorkspace(candidate.workspaceId);
  if (legacy) {
    // Bare /v3 and legacy #view URLs: only an already-saved project that is in
    // the explicitly loaded, workspace-scoped list may be restored. Missing
    // saved projects are dropped — never the first project of the list.
    const savedProject = readStored('shall.v3.project');
    if (savedProject && state.projects.some((p) => p.id === savedProject && p.workspaceId === candidate.workspaceId)) candidate.projectId = savedProject;
  }
  if (candidate.projectId) await loadConversations(candidate.projectId); else state.conversations = [];
  if (legacy && candidate.projectId) {
    const savedConv = savedConversation(candidate.projectId);
    if (savedConv && state.conversations.some((c) => c.id === savedConv && c.projectId === candidate.projectId)) candidate.conversationId = savedConv;
  }
  let context;
  try { context = authorizationContextFor(candidate.workspaceId, candidate.projectId, state.projects, state.conversations); }
  catch (error) { renderNavigationRecovery(error); return false; }
  let next;
  try { next = createNavigationState(candidate, { context, historyLimit: 200 }); }
  catch (error) { if (error instanceof RouteError) { renderNavigationRecovery(error); return false; } throw error; }
  nav = next; navContext = context;
  persistRouteMirror();
  writeRouteUrl(nav.route, 'replace');
  renderWorkspacePicker(); renderProjectLists(); renderHeader(); renderNav(); renderConversationList();
  await applyRouteChange(null, nav.route);
  return true;
}

function preferredWorkspaceId() {
  const saved = readStored(WORKSPACE_STORAGE_KEY);
  if (saved && isWorkspaceAuthorized(saved)) return saved;
  return state.workspaces.find((w) => w.isDefault === true)?.id || null;
}
function legacyHashView() {
  const raw = String(location.hash || '').replace(/^#/, '');
  if (!raw) return null;
  let view = raw.split('?')[0].split('/').filter(Boolean).pop() || '';
  try { view = decodeURIComponent(view); } catch { return null; }
  return Object.prototype.hasOwnProperty.call(VIEW_META, view) ? view : null;
}
async function bootNavigation() {
  if (!authContentAllowed()) return false;
  await loadWorkspaces();
  let parsed = null, parseError = null;
  try { parsed = parseRoute(location.href); }
  catch (error) { if (error instanceof RouteError) parseError = error; else throw error; }
  if (parsed) {
    if (!state.workspaces.length && state.workspacesError) {
      renderNavigationRecovery({ code: 'workspace/load-failed', message: state.workspacesError });
      return false;
    }
    if (!isWorkspaceAuthorized(parsed.workspaceId)) {
      renderNavigationRecovery({ code: 'workspace/unauthorized', message: `Workspace "${parsed.workspaceId}" is not available for this route.` });
      return false;
    }
    return startNavigationWithRoute(parsed, { legacy: false });
  }
  if (!parseError || parseError.code !== 'workspace/required') {
    renderNavigationRecovery(parseError || { code: 'route/invalid', message: 'This route could not be read.' });
    return false;
  }
  const workspaceId = preferredWorkspaceId();
  if (!workspaceId) {
    renderNavigationRecovery({
      code: state.workspaces.length ? 'workspace/required' : 'workspace/none',
      message: state.workspaces.length ? 'Choose a workspace to continue.' : (state.workspacesError || 'No workspace is available yet. Create a workspace with POST /api/v1/workspaces, then reload.'),
    });
    return false;
  }
  const hashView = legacyHashView();
  const savedTab = readStored('shall.v3.primaryTab');
  const experience = hashView && EXPERIENCE_IDS.includes(hashView) ? hashView : (EXPERIENCE_IDS.includes(savedTab) ? savedTab : 'chat');
  const route = { workspaceId, experience, view: hashView || experience, projectId: null, conversationId: null, folderId: null };
  return startNavigationWithRoute(route, { legacy: true });
}
async function loadCodeWorkspace() {
  const project = (state.projects || []).find((p) => p.id === state.projectId);
  let runs = []; if (state.projectId) { try { runs = (await api('/api/v1/prompts' + projectQuery())).runs || []; } catch { /* optional */ } }
  const activeRuns = runs.filter((r) => ['queued','waiting','running','scheduled'].includes(r.status)).slice(0, 6);
  const links = [['Backlog','backlog'],['Progress','progress'],['Missions','missions'],['Reality','reality'],['Autopilot','autopilot'],['Previews','previews'],['Traceability','traceability'],['Action Required','actions']];
  $('#v3-view').innerHTML = `<div class="view-inner wide v6-landing"><div class="v6-kicker">CODE WORKSPACE</div><div class="v6-hero-row"><div><h2>Engineering with evidence, not ceremony.</h2><p class="muted">${project ? `Project: ${esc(project.name)} · ` : ''}The same authoritative scheduler and evidence trail continue when you switch tabs.</p></div><button class="btn primary" data-view="chat">Open conversation</button></div>
    <div class="v6-tool-grid">${links.map(([label, view]) => `<button class="v6-tool" data-view="${view}"><strong>${esc(label)}</strong><span>Open workspace</span></button>`).join('')}</div>
    <div class="section-heading muted small" style="margin-top:18px;">Active work</div>
    ${activeRuns.length ? activeRuns.map((r) => `<div class="card" style="margin-bottom:7px;padding:12px;"><div class="row"><span class="badge neutral">${esc(r.status)}</span><strong style="flex:1;">${esc(r.title || r.prompt_text?.slice(0, 90) || r.id)}</strong><button class="btn small ghost" data-open-progress="${esc(r.id)}">Progress</button></div></div>`).join('') : '<div class="muted small">No queued, waiting or running prompts for this project.</div>'}
    <div class="muted small" style="margin-top:14px;">Repository, worktree, tests, browser preview and deployment views remain available from the shared navigation. Game Studio is a separate primary tab, not a replacement for engineering work.</div></div>`;
}
async function loadGameStudio() {
  // Any post-action reload from a Game Studio tab stays on that tab.
  if (typeof state.view === 'string' && state.view.startsWith('game-')) return loadGameSubView(state.view);
  const [gData, eData, pData] = await Promise.all([api('/api/v1/game-studio/games' + projectQuery()), api('/api/v1/game-studio/engines').catch(() => ({ engines: [] })), api('/api/v1/game-studio/creative-providers').catch(() => ({ providers: [] }))]);
  const games = gData.games || []; const engines = eData.engines || []; const providers = pData.providers || [];
  const gameCards = games.length ? games.map((g) => { const gddStatus = g.latestGdd?.status === 'approved' ? 'approved' : 'draft'; const b = g.budget || { monthlyLimitCents: 0, spentCents: 0, remainingCents: 0 }; return `<div class="card v6-game-card"><div class="row"><span class="badge neutral">${esc(g.status)}</span><strong style="flex:1;">${esc(g.name)}</strong><span class="muted small">GDD v${esc(g.latestGdd?.version ?? '—')} · ${esc(g.gddVersionCount ?? 0)} version(s)</span></div><p class="muted small" style="margin:7px 0 5px;">${esc(g.concept)}</p><div class="muted small">${esc((g.platforms || []).join(', ') || 'no platforms')} · engine ${esc(g.engine)} · genre ${esc(g.genre || 'unspecified')}${g.engineProjectRef ? ` · Godot project ${esc(g.engineProjectRef)}` : ''}${g.engineExportRef ? ` · Godot web export ${esc(g.engineExportRef)}` : ''}</div><div class="muted small" style="margin-top:4px;">GDD ${esc(gddStatus)} · budget $${(b.monthlyLimitCents / 100).toFixed(2)} / spent $${(b.spentCents / 100).toFixed(2)} · remaining $${(b.remainingCents / 100).toFixed(2)}${g.workspaceRef ? ` · workspace ${esc(g.workspaceRef)}` : ''}</div><div class="row" style="margin-top:8px;"><button class="btn small" data-game-open="${esc(g.id)}">Open GDD</button><button class="btn small ghost" data-game-gdd="${esc(g.id)}">New GDD draft</button><button class="btn small ghost" data-game-budget="${esc(g.id)}">Budget &amp; cost</button><button class="btn small ghost" data-game-studios="${esc(g.id)}">Creative studios</button><button class="btn small ghost" data-game-monetization="${esc(g.id)}">Monetization sandbox</button><button class="btn small ghost" data-game-builds="${esc(g.id)}">Builds</button><button class="btn small primary" data-game-play="${esc(g.id)}">Play this game</button><button class="btn small ghost" data-game-workforce="${esc(g.id)}">Workforce</button>${g.engine === 'godot' ? `<button class="btn small ghost" data-game-godot="${esc(g.id)}">Create/refresh Godot scaffold</button><button class="btn small ghost" data-game-godot-reference="${esc(g.id)}">Create full Godot reference</button><button class="btn small ghost" data-game-godot-export="${esc(g.id)}">Export Godot web</button><button class="btn small ghost" data-game-godot-macos="${esc(g.id)}">Export Godot macOS</button>${g.engineExportRef ? `<a class="btn small" href="/godot-web/${esc(g.id)}/index.html" target="_blank" rel="noopener">Play Godot web export</a>` : ''}` : ''}</div></div>`; }).join('') : '<div class="empty"><h3>No game projects yet</h3><p>Describe an original game in the shared composer below, or create a project with the guided form. The result is a project record and deterministic GDD draft — not a playable build.</p></div>';
  const providerCards = providers.map((p) => `<div class="card" style="padding:11px;margin-bottom:7px;"><div class="row"><span class="status st-${p.connected ? 'done' : 'pending'}">${p.connected ? 'available locally' : 'not connected'}</span><strong style="flex:1;">${esc(p.name)}</strong><span class="muted small">${esc(p.costClass)}</span></div><div class="muted small" style="margin-top:4px;">${esc((p.categories || []).join(', '))} · ${esc(p.license || 'license not recorded')}</div>${p.notes ? `<div class="muted small">${esc(p.notes)}</div>` : ''}</div>`).join('') || '<div class="muted small">No creative providers catalogued yet.</div>';
  const engineCards = engines.length ? engines.map((e) => `<div class="card" style="padding:11px;margin-bottom:7px;"><div class="row"><span class="status st-${e.status === 'configured' ? 'done' : e.status === 'detected' ? 'in_progress' : 'pending'}">${esc(e.status)}</span><strong style="flex:1;">${esc(e.name)}</strong><span class="muted small">${e.version ? 'v' + esc(e.version) : 'version unknown'}</span></div><div class="muted small" style="margin-top:4px;">${esc(e.installPath || 'No installation detected on this Mac')}${e.capabilities?.automationVerified === false ? ' · automation not verified' : ''}</div>${e.status !== 'not_detected' ? `<div class="row" style="margin-top:5px;"><button class="btn small ghost" data-game-engine-configure="${esc(e.id)}" data-game-config-value="${e.status === 'configured' ? 'false' : 'true'}">${e.status === 'configured' ? 'Unconfigure' : 'Configure'}</button></div>` : ''}</div>`).join('') : '<div class="muted small">No engine discovery has run yet. Click Discover engines; Shall will only report what is actually installed.</div>';
  const engineNote = engines.length && engines.every((e) => e.status === 'not_detected') ? '<div class="v6-callout">No supported engine installation was detected. You can still create a game concept and GDD draft; real engine integration requires a local installation and verification.</div>' : '';
  $('#v3-view').innerHTML = `<div class="view-inner wide v6-landing"><div class="v6-kicker">GAME STUDIO</div><div class="v6-hero-row"><div><h2>Create an original game, with honest checkpoints.</h2><p class="muted">Start with a prompt: Shall records a game project and a deterministic GDD draft. No playable build, asset generation or engine edit is claimed until it actually runs.</p></div><div class="row"><a class="btn primary" href="/game/" target="_blank" rel="noopener">Play reference slice</a><button class="btn" data-game-new>＋ New game project</button><button class="btn" data-game-engines-discover>Discover engines</button></div></div>
    <div class="v6-callout" style="margin-bottom:12px;"><strong>Playable reference: Lantern Meadows</strong> — an original local web slice with three levels, real keyboard/touch controls, save/restore, audio, English/Arabic presentation, two variants, offline cache and measured FPS. It is a web reference slice, not an Unreal/Unity/Godot or mobile build. <a href="/game/" target="_blank" rel="noopener">Open game</a></div>
    <div class="section-heading muted small">Game projects</div>${gameCards}${engineNote}
    <div class="section-heading muted small" style="margin-top:16px;">Engines on this Mac</div><div class="v6-two-col"><div>${engineCards}</div><div class="v6-callout"><strong>Current boundary</strong><p>This foundation records projects, GDD drafts/approvals, isolated design workspaces, engine adapter registration and $0-default budgets. It does not yet create engine projects, compile, generate characters or produce production assets. Installed engine detection is verified by filesystem inspection only; integration automation and engine builds are not verified.</p></div></div>
    <div class="section-heading muted small" style="margin-top:16px;">Creative provider catalogue</div><div class="v6-two-col"><div>${providerCards}</div><div class="v6-callout"><strong>Provider boundary</strong><p>Procedural canvas and WebAudio kits are local code authored for this repository. Every other listed provider is catalogue-only or disabled. No external account, asset marketplace, purchase or AI generation service is connected.</p><div class="muted small">Cost controls default to $0 for every new game; cost checks below are non-charging estimates and denials, never real payments.</div></div></div></div>`;
}
async function openGameGddModal(gameId) {
  try {
    const g = await api('/api/v1/game-studio/games/' + encodeURIComponent(gameId)); const gdd = g.latestGdd;
    if (!gdd) { toast('This game has no GDD draft yet.'); return; }
    const rows = Object.entries(gdd.sections || {}).map(([key, value]) => `<tr><th style="text-align:left;vertical-align:top;padding:5px 8px;border-top:1px solid var(--line);">${esc(key)}</th><td style="padding:5px 8px;border-top:1px solid var(--line);">${esc(value)}</td></tr>`).join('');
    openModal(`<h2 id="v3-modal-title">${esc(g.name)} — GDD v${esc(gdd.version)} (${esc(gdd.status)})</h2><p>Deterministic scaffold from the owner concept. Draft approval records owner intent for this document; it is not a playable build or engine integration.</p><div class="muted small">${esc((gdd.assumptions || []).join(' '))}</div><div class="muted small" style="margin-top:6px;">Traceability: ${esc(gdd.traceability?.source || 'not recorded')} · generated ${esc(gdd.traceability?.generatedAt ? fmtTime(gdd.traceability.generatedAt) : 'unknown')}${gdd.approvedAt ? ` · approved ${esc(fmtTime(gdd.approvedAt))}` : ''}${gdd.ownerNote ? ` · note: ${esc(gdd.ownerNote)}` : ''}</div><div style="max-height:380px;overflow:auto;margin-top:9px;"><table style="width:100%;border-collapse:collapse;font-size:12px;">${rows}</table></div><div class="form-actions">${gdd.status === 'draft' ? '<button class="btn primary" id="game-gdd-approve">Approve this GDD draft</button>' : ''}<button class="btn" id="game-gdd-close">Close</button></div>`);
    $('#game-gdd-close').onclick = closeModal;
    const approve = $('#game-gdd-approve'); if (approve) approve.onclick = async () => { try { await post(`/api/v1/game-studio/games/${encodeURIComponent(g.id)}/gdd/${encodeURIComponent(gdd.id)}/approve`, { note: null }); closeModal(); await loadGameStudio(); toast('GDD draft approved by owner.'); } catch (error) { toast(error.message); } };
  } catch (error) { toast(error.message); }
}
async function pollBuildJob(jobId, gameId) {
  try {
    const job = await api('/api/v1/game-studio/builds/' + encodeURIComponent(jobId));
    if (['completed', 'failed', 'interrupted'].includes(job.status)) {
      toast(job.status === 'completed' ? 'Build completed with all checkpoints verified.' : job.status === 'interrupted' ? 'Build interrupted — resume from the last completed checkpoint.' : 'Build failed: ' + (job.error || 'unknown error'));
      if (!$('#v3-modal').hidden) await openGameBuildsModal(gameId);
      return;
    }
    setTimeout(() => pollBuildJob(jobId, gameId), 600);
  } catch (error) { toast(error.message); }
}
async function openGameBuildsModal(gameId) {
  try {
    const [g, data] = await Promise.all([api('/api/v1/game-studio/games/' + encodeURIComponent(gameId)), api(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/builds`)]);
    const jobs = data.jobs || []; const allTargets = data.targets || []; const targets = allTargets.filter((t) => t.id !== 'godot_web' || g.engine === 'godot');
    const jobCards = jobs.length ? jobs.map((j) => `<div class="card" style="box-shadow:none;padding:11px;margin-bottom:8px;"><div class="row"><span class="badge ${j.status === 'completed' ? 'done' : j.status === 'failed' || j.status === 'interrupted' ? 'orange' : 'neutral'}">${esc(j.status)}</span><strong style="flex:1;">${esc(j.targetLabel)}</strong><span class="muted small">attempt ${esc(j.attemptCount)} · checkpoint ${esc(j.currentStep)}/${esc(j.steps.length)}</span></div><div class="muted small" style="margin:5px 0;overflow-wrap:anywhere;">${j.steps.map((st, i) => `<span style="margin-inline-end:9px;">${st.status === 'done' ? '✓' : st.status === 'running' ? '●' : st.status === 'failed' ? '✕' : '○'} ${esc(st.key)}</span>`).join('')}</div>${j.error ? `<div class="small" style="color:var(--red);margin-bottom:5px;overflow-wrap:anywhere;">${esc(j.error)}</div>` : ''}${j.steps.some((st) => st.output) ? `<details class="small"><summary>Checkpoint output</summary><pre style="white-space:pre-wrap;font-size:11px;max-height:160px;overflow:auto;">${esc(j.steps.filter((st) => st.output).map((st) => `[${st.key}] ${st.output}`).join('\n\n'))}</pre></details>` : ''}${['queued', 'interrupted', 'failed'].includes(j.status) ? `<button class="btn small" data-build-run="${esc(j.id)}">${j.status === 'interrupted' ? 'Resume from checkpoint' : 'Run build'}</button>` : ''}</div>`).join('') : '<div class="muted small">No build jobs yet. Start a web reference build or iOS simulator wrapper build; engine builds are not available.</div>';
    openModal(`<h2 id="v3-modal-title">Builds — ${esc(g.name)}</h2><p>Durable checkpointed builds for the feasible local targets only. Interrupted jobs resume from the last completed checkpoint; engine builds are not available without an installed engine/integration.</p><div class="card" style="box-shadow:none;margin-bottom:10px;"><div class="row"><div class="form-row" style="flex:1;"><label for="studio-build-target">Build target</label><select class="select" id="studio-build-target">${targets.map((t) => `<option value="${esc(t.id)}">${esc(t.label)} — ${esc(t.steps.join(' → '))}</option>`).join('')}</select></div><button class="btn small primary" id="studio-build-create" style="margin-top:18px;">Start build</button></div><div class="muted small">Web reference rebuilds the validated static game; iOS target runs the SwiftUI/WKWebView simulator wrapper build; Godot target re-exports the minimal Godot scaffold (requires a configured Godot project + templates). All are local; none is a production/store/device build, and Godot export is not the full Lantern Meadows engine version.</div></div><div class="section-heading muted small">Build jobs (${jobs.length})</div><div style="max-height:320px;overflow:auto;">${jobCards}</div><div class="form-actions"><button class="btn" id="studio-build-close">Close</button></div>`);
    $('#studio-build-close').onclick = closeModal;
    $('#studio-build-create').onclick = async () => { try { const job = await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/builds`, { target: $('#studio-build-target').value }); await post(`/api/v1/game-studio/builds/${encodeURIComponent(job.id)}/run`, {}); toast('Build started; polling checkpoints.'); await openGameBuildsModal(gameId); setTimeout(() => pollBuildJob(job.id, gameId), 500); } catch (error) { toast(error.message); } };
    document.querySelectorAll('[data-build-run]').forEach((button) => { button.onclick = async () => { try { await post(`/api/v1/game-studio/builds/${encodeURIComponent(button.dataset.buildRun)}/run`, {}); toast('Build resumed from checkpoint.'); await openGameBuildsModal(gameId); setTimeout(() => pollBuildJob(button.dataset.buildRun, gameId), 500); } catch (error) { toast(error.message); } }; });
  } catch (error) { toast(error.message); }
}
async function openGameWorkforceModal(gameId) {
  try {
    const [g, data] = await Promise.all([api('/api/v1/game-studio/games/' + encodeURIComponent(gameId)), api(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/workforce`)]);
    const roles = data.roles || []; const agents = data.agents || []; const assigned = roles.filter((r) => r.assigned).length;
    const cards = roles.map((r) => `<div class="card" style="box-shadow:none;padding:11px;margin-bottom:8px;"><div class="row"><span class="badge ${r.assigned ? 'done' : 'neutral'}">${esc(r.discipline)}</span><strong style="flex:1;">${esc(r.name)}</strong>${r.assigned ? `<span class="muted small">${esc(r.assignment.status)} · ${esc(r.assignment.agentName || r.assignment.assignee)}</span>` : ''}</div><div class="muted small" style="margin:4px 0;">${esc(r.description)}</div><div class="muted small">Responsibilities: ${esc((r.responsibilities || []).join(' · '))}</div><div class="muted small">Capabilities: ${esc((r.capabilities || []).join(', '))}</div><div class="row" style="margin-top:6px;">${!r.assigned ? `<select class="select" data-workforce-agent="${esc(r.slug)}" aria-label="AgentOrg agent for ${esc(r.name)}" style="max-width:240px;"><option value="">Planning slot only</option>${agents.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} · ${esc(a.role)}</option>`).join('')}</select><button class="btn small" data-workforce-assign="${esc(r.slug)}" data-workforce-status="planned">Plan this role</button>` : `<button class="btn small" data-workforce-assign="${esc(r.slug)}" data-workforce-status="${r.assignment.status === 'active' ? 'inactive' : 'active'}">${r.assignment.status === 'active' ? 'Deactivate' : 'Activate'}</button><button class="btn small ghost" data-workforce-remove="${esc(r.slug)}">Remove</button>`}</div></div>`).join('');
    openModal(`<h2 id="v3-modal-title">Game production workforce — ${esc(g.name)}</h2><p>Assign production roles to this game as <strong>planning metadata</strong>. This does not hire, pay or execute an agent, grant tool permissions or claim a person is working. ${assigned} of ${roles.length} roles planned/active.</p><div style="max-height:460px;overflow:auto;">${cards}</div><div class="form-actions"><button class="btn" id="studio-workforce-close">Close</button></div>`);
    $('#studio-workforce-close').onclick = closeModal;
    document.querySelectorAll('[data-workforce-assign]').forEach((button) => { button.onclick = async () => { try { const agentId = document.querySelector(`[data-workforce-agent="${button.dataset.workforceAssign}"]`)?.value || null; await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/workforce/assign`, { roleSlug: button.dataset.workforceAssign, assignee: 'Owner-planned', status: button.dataset.workforceStatus, agentId }); toast('Workforce role planning updated.'); await openGameWorkforceModal(gameId); } catch (error) { toast(error.message); } }; });
    document.querySelectorAll('[data-workforce-remove]').forEach((button) => { button.onclick = async () => { try { await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/workforce/remove`, { roleSlug: button.dataset.workforceRemove }); toast('Workforce role removed from this game plan.'); await openGameWorkforceModal(gameId); } catch (error) { toast(error.message); } }; });
  } catch (error) { toast(error.message); }
}
async function openGameMonetizationModal(gameId) {
  try {
    const [g, m] = await Promise.all([api('/api/v1/game-studio/games/' + encodeURIComponent(gameId)), api(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/monetization`)]);
    const products = (m.products || []).map((p) => `<div class="card" style="box-shadow:none;padding:11px;margin-bottom:7px;"><div class="row"><span class="badge ${p.owned ? 'done' : 'neutral'}">${p.owned ? 'owned' : p.kind}</span><strong style="flex:1;">${esc(p.name)}</strong><span class="muted small">${esc(p.priceSparks)} sparks</span></div><div class="muted small" style="margin:4px 0 6px;">${esc(p.description)}</div><button class="btn small" data-sandbox-buy="${esc(p.id)}" ${p.owned || m.wallet.balanceSparks < p.priceSparks ? 'disabled' : ''}>${p.owned ? 'Entitlement owned' : 'Buy with virtual sparks'}</button></div>`).join('');
    const ledger = (m.ledger || []).length ? m.ledger.map((e) => `<div class="row small" style="padding:4px 0;border-top:1px solid var(--line);"><span class="badge ${e.kind === 'spend' ? 'orange' : 'neutral'}">${esc(e.kind)}</span><span style="flex:1;">${e.kind === 'spend' ? '−' : '+'}${esc(e.sparks)} sparks · ${esc(e.note || '')}</span><span class="muted">${esc(fmtTime(e.createdAt))}</span></div>`).join('') : '<div class="muted small">No sandbox ledger entries yet.</div>';
    openModal(`<h2 id="v3-modal-title">Monetization sandbox — ${esc(g.name)}</h2><p>${esc(m.boundary)}</p>
      <div class="card" style="box-shadow:none;margin-bottom:9px;"><div class="row"><span class="badge ${m.sandboxEnabled ? 'done' : 'neutral'}">${m.sandboxEnabled ? 'sandbox enabled' : 'sandbox disabled'}</span><strong style="flex:1;">Virtual balance: ${esc(m.wallet.balanceSparks)} sparks</strong><span class="muted small">real payments: off · live ads: off</span></div><div class="row" style="margin-top:8px;"><button class="btn small" id="studio-monetization-toggle">${m.sandboxEnabled ? 'Disable sandbox' : 'Enable local sandbox'}</button><button class="btn small" id="studio-monetization-earn" ${m.sandboxEnabled ? '' : 'disabled'}>Earn 3 virtual sparks</button></div><div class="muted small" style="margin-top:6px;overflow-wrap:anywhere;">Virtual sparks are local test currency. No payment method, ad SDK, store submission, external network or real charge is involved.</div></div>
      <div class="section-heading muted small">Sandbox cosmetics</div>${products}
      <div class="section-heading muted small">Sandbox ledger</div><div style="max-height:180px;overflow:auto;">${ledger}</div>
      <div class="form-actions"><button class="btn" id="studio-monetization-close">Close</button></div>`);
    $('#studio-monetization-close').onclick = closeModal;
    $('#studio-monetization-toggle').onclick = async () => { try { await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/monetization/policy`, { sandboxEnabled: !m.sandboxEnabled }); toast(m.sandboxEnabled ? 'Sandbox disabled.' : 'Local monetization sandbox enabled.'); await openGameMonetizationModal(gameId); } catch (error) { toast(error.message); } };
    $('#studio-monetization-earn').onclick = async () => { try { await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/monetization/earn`, { sparks: 3, reason: 'owner sandbox test reward' }); toast('3 virtual sparks added.'); await openGameMonetizationModal(gameId); } catch (error) { toast(error.message); } };
    document.querySelectorAll('[data-sandbox-buy]').forEach((button) => { button.onclick = async () => { try { const result = await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/monetization/purchase`, { productId: button.dataset.sandboxBuy }); toast(result.alreadyOwned ? 'Already owned; no sparks charged.' : 'Sandbox cosmetic purchased with virtual sparks.'); await openGameMonetizationModal(gameId); } catch (error) { toast(error.message); } }; });
  } catch (error) { toast(error.message); }
}
async function openGamePlayUrl(gameId) { try { const profile = await api(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/play-profile`); if (!profile.playable) { toast('Set an active world, character or animation in Creative studios first.'); return; } window.open(profile.playUrl, '_blank', 'noopener'); } catch (error) { toast(error.message); } }
function audioPlayUrl(spec) { try { return '/game/?audio=' + encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify({ waveform: spec.waveform, durationMs: spec.durationMs, frequencies: spec.frequencies, notes: spec.notes }))))); } catch { return '/game/'; } }
function previewAudioCue(asset) { try { const AC = window.AudioContext || window.webkitAudioContext; if (!AC || !asset?.spec?.frequencies?.length) return false; const ctx = new AC(); const duration = (asset.spec.durationMs / 1000) / asset.spec.frequencies.length; let at = ctx.currentTime + 0.02; asset.spec.frequencies.forEach((frequency) => { const osc = ctx.createOscillator(); const gain = ctx.createGain(); osc.type = asset.spec.waveform || 'sine'; osc.frequency.value = frequency; gain.gain.setValueAtTime(0.0001, at); gain.gain.exponentialRampToValueAtTime(0.055, at + 0.012); gain.gain.exponentialRampToValueAtTime(0.0001, at + duration); osc.connect(gain); gain.connect(ctx.destination); osc.start(at); osc.stop(at + duration + 0.02); at += duration; }); setTimeout(() => ctx.close().catch(() => {}), asset.spec.durationMs + 300); return true; } catch { return false; } }
function worldPlayUrl(world) { try { return '/game/?world=' + encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify(world))))); } catch { return '/game/'; } }
function characterPlayUrl(svgText) { try { return '/game/?character=' + encodeURIComponent(btoa(unescape(encodeURIComponent(svgText)))); } catch { return '/game/'; } }
function animationPlayUrl(character, animation) { try { const anim = encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify({ clip: animation.spec.clip, durationMs: animation.spec.durationMs, keyframes: animation.spec.keyframes }))))); return characterPlayUrl(character.svgText) + '&anim=' + anim; } catch { return '/game/'; } }
async function openGameCreativeStudios(gameId) {
  try {
    const [g, data, profile] = await Promise.all([api('/api/v1/game-studio/games/' + encodeURIComponent(gameId)), api(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/assets`), api(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/play-profile`).catch(() => ({ defaults: {}, playable: false }))]);
    const assets = data.assets || []; const characters = assets.filter((a) => a.kind === 'character'); const animations = assets.filter((a) => a.kind === 'animation'); const pinned = profile.defaults || {};
    const preview = (a) => a.svgText ? `<img src="data:image/svg+xml,${encodeURIComponent(a.svgText)}" alt="${esc(a.name)} preview" style="width:100px;height:100px;object-fit:contain;border:1px solid var(--line);border-radius:12px;background:var(--surface-2);flex:0 0 100px;" />` : `<div style="width:100px;height:100px;border:1px solid var(--line);border-radius:12px;display:grid;place-items:center;flex:0 0 100px;font-size:11px;color:var(--muted);">${a.kind === 'audio' ? 'audio cue' : 'animation clip'}</div>`;
    const assetCards = assets.length ? assets.map((a) => `<div class="card" style="padding:10px;display:flex;gap:12px;align-items:center;margin-bottom:8px;">${preview(a)}<div style="min-width:0;flex:1;"><div class="row"><span class="badge neutral">${esc(a.kind)}</span><strong>${esc(a.name)}</strong><span class="muted small">v${esc(a.version)} · ${esc(a.status)}</span></div>${a.kind === 'animation' ? `<div class="muted small">clip ${esc(a.spec.clip)} · ${esc(a.spec.durationMs)} ms · character ${esc(a.spec.characterAssetId)}</div><button class="btn small ghost" data-studio-check="${esc(a.id)}">Check / apply animation</button>${characters.find((c) => c.id === a.spec.characterAssetId) ? `<a class="btn small" href="${animationPlayUrl(characters.find((c) => c.id === a.spec.characterAssetId), a)}" target="_blank" rel="noopener">Play with animation</a>` : ''}<button class="btn small ghost" data-studio-default="${esc(a.id)}" data-studio-kind="animation">Use as active animation</button>` : a.kind === 'world' ? `<div class="muted small">${a.spec.world?.fireflies?.length ?? 0} fireflies · ${a.spec.world?.walls?.length ?? 0} walls · theme ${esc(a.spec.world?.theme || '')} · seed ${esc(a.spec.seed)}</div><a class="btn small" href="${worldPlayUrl(a.spec.world)}" target="_blank" rel="noopener">Play generated world</a> <button class="btn small ghost" data-studio-default="${esc(a.id)}" data-studio-kind="world">Use as active world</button>` : a.kind === 'audio' ? `<div class="muted small">${esc(a.spec.waveform)} · ${esc(a.spec.baseHz)} Hz × [${esc((a.spec.notes || []).join(', '))}] · ${esc(a.spec.durationMs)} ms</div><button class="btn small" data-studio-audio="${esc(a.id)}">Preview synthesized cue</button><a class="btn small" href="${audioPlayUrl(a.spec)}" target="_blank" rel="noopener">Play with audio</a> <button class="btn small ghost" data-studio-default="${esc(a.id)}" data-studio-kind="audio">Use as active audio</button>` : a.kind === 'cinematic' ? `<div class="muted small">scene ${esc(a.spec.scene)} · ${esc((a.spec.panels || []).length)} shots · ${esc((a.spec.panels || []).map((p) => p.title).join(' → '))}</div><button class="btn small ghost" data-studio-default="${esc(a.id)}" data-studio-kind="cinematic">Use as active cinematic</button>` : `<div class="muted small">palette ${esc(a.spec.palette || (a.spec.imported ? 'imported' : ''))} · ${esc((a.spec.traits || []).join(', '))}</div><a class="btn small" href="${characterPlayUrl(a.svgText)}" target="_blank" rel="noopener">Play with character</a> <button class="btn small ghost" data-studio-default="${esc(a.id)}" data-studio-kind="character">Use as active character</button>`}</div></div>`).join('') : '<div class="muted small">No original assets generated yet. Create a character, world or animation clip — no external generation service is called.</div>';
    openModal(`<h2 id="v3-modal-title">Creative studios — ${esc(g.name)}</h2><p>Procedural, original, local asset generation with deterministic specs. No external marketplace, paid provider or AI image/audio service is called. Import accepts only safe SVG (no scripts, events, external links or embedded content).</p>
      <div class="v6-two-col">
        <div class="card" style="box-shadow:none;"><h3>Character Studio</h3><div class="form-row"><label for="studio-char-name">Character name</label><input class="input" id="studio-char-name" value="Ember Fox" /></div><div class="form-row"><label for="studio-char-palette">Palette</label><select class="select" id="studio-char-palette"><option value="ember">Ember</option><option value="moss">Moss</option><option value="moon">Moon</option></select></div><button class="btn small" id="studio-char-create">Generate character</button><div class="form-row" style="margin-top:8px;"><label for="studio-import-file">Import safe SVG character</label><input type="file" id="studio-import-file" accept=".svg,image/svg+xml" /></div></div>
        <div class="card" style="box-shadow:none;"><h3>World Studio</h3><div class="form-row"><label for="studio-world-name">World name</label><input class="input" id="studio-world-name" value="Generated Meadow" /></div><div class="row"><div class="form-row" style="flex:1;"><label for="studio-world-theme">Theme</label><select class="select" id="studio-world-theme"><option value="meadow">Meadow</option><option value="twilight">Twilight</option><option value="frost">Frost</option></select></div><div class="form-row" style="flex:1;"><label for="studio-world-seed">Seed</label><input class="input" id="studio-world-seed" type="number" value="42" /></div></div><button class="btn small" id="studio-world-create">Generate world</button></div>
        <div class="card" style="box-shadow:none;"><h3>Animation Studio</h3><div class="form-row"><label for="studio-anim-character">Character</label><select class="select" id="studio-anim-character">${characters.length ? characters.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} · v${esc(c.version)}</option>`).join('') : '<option value="">Create a character first</option>'}</select></div><div class="row"><div class="form-row" style="flex:1;"><label for="studio-anim-name">Clip name</label><input class="input" id="studio-anim-name" value="Idle" /></div><div class="form-row" style="flex:1;"><label for="studio-anim-clip">Clip</label><select class="select" id="studio-anim-clip"><option value="idle">Idle</option><option value="hop">Hop</option><option value="glide">Glide</option></select></div></div><button class="btn small" id="studio-anim-create" ${characters.length ? '' : 'disabled'}>Generate animation</button><div class="muted small" style="margin-top:6px;">Check validates keyframes and referenced character, then marks the clip approved; applying stays a preview (not an engine animation graph).</div></div>
        <div class="card" style="box-shadow:none;"><h3>Audio Studio</h3><div class="form-row"><label for="studio-audio-name">Cue name</label><input class="input" id="studio-audio-name" value="Lantern Chime" /></div><div class="row"><div class="form-row" style="flex:1;"><label for="studio-audio-waveform">Waveform</label><select class="select" id="studio-audio-waveform"><option value="sine">Sine</option><option value="triangle">Triangle</option><option value="square">Square</option><option value="sawtooth">Sawtooth</option></select></div><div class="form-row" style="flex:1;"><label for="studio-audio-hz">Base Hz</label><input class="input" id="studio-audio-hz" type="number" value="440" /></div></div><div class="row"><div class="form-row" style="flex:1;"><label for="studio-audio-ms">Duration ms</label><input class="input" id="studio-audio-ms" type="number" value="800" /></div><div class="form-row" style="flex:1;"><label for="studio-audio-notes">Notes (semitones)</label><input class="input" id="studio-audio-notes" value="0, 4, 7" /></div></div><button class="btn small" id="studio-audio-create">Generate audio cue</button><div class="muted small" style="margin-top:6px;">Local WebAudio synthesis only — no samples, network, music license or audio engine export.</div></div>
        <div class="card" style="box-shadow:none;"><h3>Cinematic Studio</h3><div class="form-row"><label for="studio-cinematic-name">Storyboard name</label><input class="input" id="studio-cinematic-name" value="Lantern Storyboard" /></div><div class="row"><div class="form-row" style="flex:1;"><label for="studio-cinematic-scene">Scene</label><select class="select" id="studio-cinematic-scene"><option value="arrival">Arrival</option><option value="lantern">Lantern</option><option value="shadow">Shadow</option></select></div><div class="form-row" style="flex:1;"><label for="studio-cinematic-character">Character (optional)</label><select class="select" id="studio-cinematic-character"><option value="">None</option>${characters.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></div></div><button class="btn small" id="studio-cinematic-create">Generate storyboard</button><div class="muted small" style="margin-top:6px;">Procedural 3-shot storyboard + SVG preview; not a rendered cinematic, video or engine timeline.</div></div>
      </div>
      <div class="v6-callout" style="margin-top:10px;"><strong>Active play defaults</strong> — world ${pinned.worldAssetId ? esc(pinned.worldAssetId) : 'none'} · character ${pinned.characterAssetId ? esc(pinned.characterAssetId) : 'none'} · animation ${pinned.animationAssetId ? esc(pinned.animationAssetId) : 'none'} · audio ${pinned.audioAssetId ? esc(pinned.audioAssetId) : 'none'} · cinematic ${pinned.cinematicAssetId ? esc(pinned.cinematicAssetId) : 'none'}. Use <strong>Play this game</strong> on the game card after setting active assets; all specs are revalidated by the game.</div>
      <div class="section-heading muted small" style="margin-top:14px;">Game creative assets (${assets.length})</div><div style="max-height:270px;overflow:auto;">${assetCards}</div>
      <div class="form-actions"><button class="btn" id="studio-close">Close</button></div>`);
    $('#studio-close').onclick = closeModal;
    $('#studio-char-create').onclick = async () => { try { await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/assets`, { kind: 'character', name: $('#studio-char-name').value.trim(), palette: $('#studio-char-palette').value }); toast('Original character generated.'); await openGameCreativeStudios(gameId); } catch (error) { toast(error.message); } };
    $('#studio-world-create').onclick = async () => { const seedRaw = $('#studio-world-seed').value.trim(); try { await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/assets`, { kind: 'world', name: $('#studio-world-name').value.trim(), theme: $('#studio-world-theme').value, seed: seedRaw === '' ? null : Number(seedRaw) }); toast('World spec + preview generated.'); await openGameCreativeStudios(gameId); } catch (error) { toast(error.message); } };
    $('#studio-anim-create').onclick = async () => { try { await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/assets`, { kind: 'animation', name: $('#studio-anim-name').value.trim(), characterAssetId: $('#studio-anim-character').value, clip: $('#studio-anim-clip').value, durationMs: 900 }); toast('Animation clip generated.'); await openGameCreativeStudios(gameId); } catch (error) { toast(error.message); } };
    $('#studio-import-file').onchange = async () => { const file = $('#studio-import-file').files?.[0]; if (!file) return; try { const svgText = await file.text(); const name = file.name.replace(/\.svg$/i, '').slice(0, 100) || 'Imported character'; await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/assets/import`, { kind: 'character', name, svgText }); toast('Safe SVG character imported.'); await openGameCreativeStudios(gameId); } catch (error) { toast(error.message); } };
    $('#studio-audio-create').onclick = async () => { const notes = $('#studio-audio-notes').value.split(',').map((v) => Number(v.trim())).filter((v) => Number.isFinite(v)); try { await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/assets`, { kind: 'audio', name: $('#studio-audio-name').value.trim(), waveform: $('#studio-audio-waveform').value, baseHz: Number($('#studio-audio-hz').value), durationMs: Number($('#studio-audio-ms').value), notes }); toast('Original audio cue spec generated.'); await openGameCreativeStudios(gameId); } catch (error) { toast(error.message); } };
    $('#studio-cinematic-create').onclick = async () => { try { await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/assets`, { kind: 'cinematic', name: $('#studio-cinematic-name').value.trim(), scene: $('#studio-cinematic-scene').value, characterAssetId: $('#studio-cinematic-character').value || null }); toast('Cinematic storyboard generated.'); await openGameCreativeStudios(gameId); } catch (error) { toast(error.message); } };
    document.querySelectorAll('[data-studio-check]').forEach((button) => { button.onclick = async () => { try { const result = await post(`/api/v1/game-studio/assets/${encodeURIComponent(button.dataset.studioCheck)}/check`, {}); toast(result.valid ? 'Animation check passed and clip approved.' : 'Animation issues: ' + result.issues.join('; ')); await openGameCreativeStudios(gameId); } catch (error) { toast(error.message); } }; });
    document.querySelectorAll('[data-studio-default]').forEach((button) => { button.onclick = async () => { try { const asset = assets.find((a) => a.id === button.dataset.studioDefault); const payload = asset.kind === 'world' ? { worldAssetId: asset.id } : asset.kind === 'character' ? { characterAssetId: asset.id } : asset.kind === 'animation' ? { animationAssetId: asset.id, characterAssetId: asset.spec.characterAssetId } : asset.kind === 'audio' ? { audioAssetId: asset.id } : { cinematicAssetId: asset.id }; await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/play-defaults`, payload); toast('Active play default updated.'); await openGameCreativeStudios(gameId); } catch (error) { toast(error.message); } }; });
    document.querySelectorAll('[data-studio-audio]').forEach((button) => { button.onclick = () => { const asset = assets.find((a) => a.id === button.dataset.studioAudio); if (previewAudioCue(asset)) { window.__studioAudioPreviewCount = (window.__studioAudioPreviewCount || 0) + 1; toast('Synthesized audio cue preview playing locally.'); } else toast('WebAudio is unavailable in this browser.'); }; });
  } catch (error) { toast(error.message); }
}
async function openGameBudgetModal(gameId) {
  try {
    const [g, b, eventsData] = await Promise.all([api('/api/v1/game-studio/games/' + encodeURIComponent(gameId)), api(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/budget`), api(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/cost-events`).catch(() => ({ events: [] }))]);
    const events = eventsData.events || [];
    const rows = events.length ? events.map((e) => `<div class="row small" style="padding:4px 0;border-top:1px solid var(--line);"><span class="badge ${e.kind === 'denied' ? 'orange' : 'neutral'}">${esc(e.kind)}</span><span style="flex:1;">$${(e.amountCents / 100).toFixed(2)} · ${esc(e.category || 'general')} · ${esc(e.description || '')}</span><span class="muted">${esc(fmtTime(e.createdAt))}</span></div>`).join('') : '<div class="muted small">No cost checks recorded yet.</div>';
    openModal(`<h2 id="v3-modal-title">Budget &amp; cost — ${esc(g.name)}</h2><p>Budget limits are enforced before paid creative capacity could be used. Cost checks are non-charging estimates/denials; this build never calls a paid provider.</p>
      <div class="card" style="box-shadow:none;margin-bottom:9px;"><div class="row"><span class="badge neutral">remaining $${(b.remainingCents / 100).toFixed(2)}</span><span class="muted small">spent $${(b.spentCents / 100).toFixed(2)} of $${(b.monthlyLimitCents / 100).toFixed(2)}</span></div><div class="form-row" style="margin-top:8px;"><label for="game-budget-limit">Monthly game budget (USD)</label><input class="input" id="game-budget-limit" type="number" min="0" step="0.01" value="${(b.monthlyLimitCents / 100).toFixed(2)}" /></div><button class="btn small" id="game-budget-save">Save budget</button></div>
      <div class="card" style="box-shadow:none;margin-bottom:9px;"><strong>Non-charging cost check</strong><div class="row" style="margin-top:7px;"><div class="form-row" style="flex:1;"><label for="game-cost-amount">Amount (USD)</label><input class="input" id="game-cost-amount" type="number" min="0.01" step="0.01" value="5.00" /></div><div class="form-row" style="flex:1;"><label for="game-cost-category">Category</label><input class="input" id="game-cost-category" value="3d_assets" /></div></div><button class="btn small" id="game-cost-check">Check against budget</button><div id="game-cost-result" class="muted small" style="margin-top:6px;">No check run.</div></div>
      <div class="section-heading muted small">Recent cost checks</div><div style="max-height:180px;overflow:auto;">${rows}</div>
      <div class="form-actions"><button class="btn" id="game-budget-close">Close</button></div>`);
    $('#game-budget-close').onclick = closeModal;
    $('#game-budget-save').onclick = async () => { const dollars = Number($('#game-budget-limit').value); if (!Number.isFinite(dollars) || dollars < 0) { toast('Enter a non-negative budget.'); return; } try { await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/budget`, { monthlyLimitCents: Math.round(dollars * 100) }); toast('Game budget saved. Default remains $0 unless you explicitly raise it.'); await openGameBudgetModal(gameId); await loadGameStudio(); } catch (error) { toast(error.message); } };
    $('#game-cost-check').onclick = async () => { const dollars = Number($('#game-cost-amount').value); try { const result = await post(`/api/v1/game-studio/games/${encodeURIComponent(gameId)}/cost-checks`, { amountCents: Math.round(dollars * 100), category: $('#game-cost-category').value.trim() || 'general' }); const el = $('#game-cost-result'); if (el) el.textContent = result.reason; toast(result.allowed ? 'Cost check fits budget (estimate only).' : 'Denied by game budget — no provider was called.'); await openGameBudgetModal(gameId); } catch (error) { toast(error.message); } };
  } catch (error) { toast(error.message); }
}
function openGameNewModal() {
  if (!state.projectId) { toast('Choose an explicit project first.'); return; }
  openModal(`<h2 id="v3-modal-title">New game project</h2><p>Create an isolated game project record under the selected project. A deterministic draft GDD is generated; no engine project or playable build is created.</p>
    <div class="form-row"><label for="game-name">Game name</label><input class="input" id="game-name" /></div>
    <div class="form-row"><label for="game-concept">Original concept</label><textarea class="input" id="game-concept" rows="4"></textarea></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="game-genre">Genre</label><input class="input" id="game-genre" /></div><div class="form-row" style="flex:1;"><label for="game-engine">Engine</label><select class="select" id="game-engine"><option value="auto">Auto</option><option value="unreal">Unreal Engine</option><option value="unity">Unity</option><option value="godot">Godot</option></select></div></div>
    <div class="row"><label class="small muted"><input type="checkbox" id="game-android" checked /> Android</label><label class="small muted"><input type="checkbox" id="game-ios" checked /> iOS</label></div>
    <div class="form-actions"><button class="btn" id="game-cancel">Cancel</button><button class="btn primary" id="game-save">Create game project</button></div>`);
  $('#game-cancel').onclick = closeModal;
  $('#game-save').onclick = async () => { const platforms = []; if ($('#game-android').checked) platforms.push('android'); if ($('#game-ios').checked) platforms.push('ios'); try { await post('/api/v1/game-studio/games', { projectId: state.projectId, name: $('#game-name').value.trim(), concept: $('#game-concept').value.trim(), genre: $('#game-genre').value.trim() || null, platforms: platforms.length ? platforms : ['android','ios'], engine: $('#game-engine').value }); closeModal(); await loadGameStudio(); toast('Game project + GDD draft created. No playable build yet.'); } catch (error) { toast(error.message); } };
  $('#game-name').focus();
}
async function createGameFromPrompt(text) {
  if (!state.projectId) { toast('Choose an explicit project first.'); return false; }
  const name = text.split('\n')[0].trim().slice(0, 80) || 'Untitled game';
  try { await post('/api/v1/game-studio/games', { projectId: state.projectId, name, concept: text, platforms: ['android','ios'], engine: 'auto' }); const ta = $('#v3-input'); ta.value = ''; autosize(); saveDraft(); await loadGameStudio(); toast('Game project + deterministic GDD draft created. This is not a playable build yet.'); return true; }
  catch (error) { toast(error.message); return false; }
}

// ---------------------------------------------------------------------------
// V6.5 sidebar view renderers (new IA view ids)
// ---------------------------------------------------------------------------
function sidebarViewEmptyHtml(title, body, action = '') {
  return `<div class="view-inner"><div class="empty"><h3>${esc(title)}</h3><p>${esc(body)}</p>${action}</div></div>`;
}
function sidebarProjectRequiredHtml(title, body) {
  return sidebarViewEmptyHtml(title, body, '<button class="btn small" data-view="chat">Open chat</button>');
}

async function loadGoalsView() {
  if (!state.projectId) { $('#v3-view').innerHTML = sidebarProjectRequiredHtml('Choose a project to see Goals', 'Goals are project-scoped outcomes. Pick an explicit project to see its goals.'); return; }
  await loadGoals({ silent: true });
  renderGoalsView();
}
function renderGoalsView() {
  const goals = state.goals || [];
  const cards = goals.map((g) => `<article class="card" style="margin-bottom:8px;padding:12px;">
    <div class="row">${goalBadgeHtml(g)}<strong style="flex:1;min-width:0;">${esc(g.title || 'Untitled goal')}</strong><span class="muted small">${esc(goalPercentText(g.progress))}</span></div>
    ${g.objective ? `<p class="muted small" style="margin:6px 0;white-space:pre-wrap;">${esc(g.objective)}</p>` : ''}
    <div class="muted small">${Array.isArray(g.acceptanceCriteria) ? `${g.acceptanceCriteria.length} acceptance criteria` : 'Acceptance criteria not recorded'} · priority ${esc(g.priority || 'normal')}${g.deadlineAt ? ` · due ${esc(fmtTime(g.deadlineAt))}` : ''}</div>
    <div class="row" style="margin-top:8px;"><button class="btn small" data-goal-open="${esc(g.id)}">Open goal</button><button class="btn small ghost" data-goal-progress="${esc(g.id)}">Progress &amp; proof</button><button class="btn small ghost" data-goal-edit="${esc(g.id)}">Edit</button></div>
  </article>`).join('');
  const empty = `<div class="empty"><h3>No goals yet</h3><p>Set an outcome with measurable acceptance criteria so verified progress can be measured. Goals are separate from individual prompts.</p><button class="btn primary" data-goal-new>＋ New goal</button></div>`;
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>${esc(viewMetaFor('goals')[0])}</h2><p>Owner-set outcomes with acceptance criteria and verified progress. A goal is not completed by an agent's claim alone.</p></div><button class="btn primary" data-goal-new>＋ New goal</button></div>${cards || empty}</div>`;
}

async function loadQueueView() {
  if (!state.projectId) { $('#v3-view').innerHTML = sidebarProjectRequiredHtml('Choose a project to see the Queue', 'The queue is scoped to the explicit project. Pick one to see running, queued and waiting prompts.'); return; }
  await loadQueueTray({ silent: true });
  renderQueueView();
}
function renderQueueView() {
  const rows = state.queueItems || [];
  const cards = rows.map((row) => `<article class="card" style="margin-bottom:7px;padding:12px;">
    <div class="row">${queueStatusBadge(row.status)}<strong style="flex:1;min-width:0;">${esc(queueTitle(row))}</strong><span class="muted small">${esc(queueModelLabel(row))}</span></div>
    ${row.prompt_text ? `<p class="muted small" style="margin:6px 0;white-space:pre-wrap;">${esc(queuePreview(row))}</p>` : ''}
    <div class="row" style="margin-top:6px;"><span class="muted small">${esc((row.created_at || row.createdAt) ? fmtTime(row.created_at || row.createdAt) : '')}</span><span class="growth"></span><button class="btn small ghost" data-open-progress="${esc(row.id)}">Progress &amp; evidence</button></div>
  </article>`).join('');
  const empty = `<div class="empty"><h3>Nothing in the queue</h3><p>Prompts that are running, queued or waiting for local capacity appear here. Use the chat composer's inline queue tray to add, edit, pause or send work.</p></div>`;
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>${esc(viewMetaFor('queue')[0])}</h2><p>${esc(queueCountsText(state.queueCounts))} in this project. The queue is the same durable scheduler the chat tray reads.</p></div><button class="btn small" data-view="chat">Open chat composer</button></div>${cards || empty}</div>`;
}

async function loadKnowledgeView() {
  if (!state.projectId) { $('#v3-view').innerHTML = sidebarProjectRequiredHtml('Choose a project to see Knowledge', 'Knowledge records are project-scoped. Pick an explicit project to see its context.'); return; }
  const data = await api('/api/v1/knowledge' + projectQuery());
  const records = Array.isArray(data.records) ? data.records : [];
  const cards = records.map((r) => `<article class="card" style="margin-bottom:8px;padding:12px;">
    <div class="row"><span class="badge ${r.verification_status === 'verified' ? 'green' : 'neutral'}">${esc(r.verification_status || 'unverified')}</span><strong>${esc(r.category || 'Knowledge')}</strong><span class="growth muted small">${esc(fmtTime(r.updated_at || r.created_at))}</span></div>
    <p class="small" style="margin:6px 0;white-space:pre-wrap;">${esc(r.content || '')}</p>
    ${r.source_uri ? `<div class="muted small" style="overflow-wrap:anywhere;">Source: ${esc(r.source_uri)}</div>` : ''}
  </article>`).join('');
  const empty = `<div class="empty"><h3>No knowledge records yet</h3><p>Capture decisions, constraints and domain facts for this project so agents can use owner-approved context. Records stay explicitly unverified until evidence is recorded.</p><button class="btn" data-view="memory">Open Memory</button></div>`;
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>${esc(viewMetaFor('knowledge')[0])}</h2><p>Project-scoped knowledge records with provenance and verification status.</p></div><button class="btn small" data-view="memory">Memory &amp; context</button></div>${cards || empty}</div>`;
}

async function loadCodeFilesView() {
  if (!state.projectId) { $('#v3-view').innerHTML = sidebarProjectRequiredHtml('Choose a project to see Files', 'Repositories and worktrees are project-scoped. Pick an explicit project first.'); return; }
  const projectId = encodeURIComponent(state.projectId);
  const [repoData, wtData] = await Promise.all([
    api(`/api/v1/projects/${projectId}/repositories`),
    api(`/api/v1/projects/${projectId}/worktrees`).catch(() => ({ worktrees: [] })),
  ]);
  const repos = repoData.repositories || [];
  const worktrees = wtData.worktrees || [];
  const cards = repos.map((r) => {
    const mine = worktrees.filter((w) => w.repository_id === r.id || w.repositoryId === r.id);
    const wts = mine.map((w) => `<div class="criterion" style="margin-top:6px;"><div class="criterion-main"><div class="criterion-title"><code>${esc(w.branch || w.id)}</code></div><div class="criterion-evidence" style="overflow-wrap:anywhere;">${esc(w.path || 'path not recorded')} · ${esc(w.state || 'state unknown')}</div></div><span class="badge neutral">worktree</span></div>`).join('');
    return `<article class="card" style="margin-bottom:8px;padding:12px;">
      <div class="row"><span class="badge neutral">${esc(r.provider || 'repository')}</span><strong>${esc(r.name || r.id)}</strong><span class="growth muted small">${esc(r.default_branch || 'default branch not recorded')}</span></div>
      <div class="muted small" style="margin-top:5px;overflow-wrap:anywhere;">${r.local_path ? `Local path <code>${esc(r.local_path)}</code>` : 'No local path recorded for this repository.'}${r.url ? ` · ${esc(r.url)}` : ''}</div>
      ${wts || '<div class="muted small" style="margin-top:5px;">No isolated worktrees recorded for this repository.</div>'}
    </article>`;
  }).join('');
  const empty = `<div class="empty"><h3>No linked repositories</h3><p>Repositories, their local paths and isolated worktrees appear here after they are linked to this project. This view only reports repository and worktree metadata the runtime actually stores.</p></div>`;
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>${esc(viewMetaFor('code-files')[0])}</h2><p>Linked repositories, local paths and isolated worktrees for this project. A full file browser is not exposed by the current runtime.</p></div><button class="btn small" data-view="code">Open Code workspace</button></div>${cards || empty}</div>`;
}

async function loadCodeChangesView() {
  if (!state.projectId) { $('#v3-view').innerHTML = sidebarProjectRequiredHtml('Choose a project to see Changes', 'Change evidence is bound to an explicit project. Pick one to see recent prompt-linked changes.'); return; }
  const data = await api('/api/v1/prompts' + projectQuery({ limit: '40' }));
  const runs = (Array.isArray(data.runs) ? data.runs : []).slice(0, 20);
  const cards = runs.map((r) => `<article class="card" style="margin-bottom:7px;padding:12px;"><div class="row">${statusBadge(categoryOf(r.status), r.status)}<strong style="flex:1;min-width:0;">${esc(r.title || r.prompt_text?.slice(0, 90) || r.id)}</strong><span class="muted small">${esc(fmtTime(r.created_at || r.createdAt))}</span><button class="btn small ghost" data-open-progress="${esc(r.id)}">Progress &amp; evidence</button></div></article>`).join('');
  const empty = `<div class="empty"><h3>No change evidence yet</h3><p>Prompts that run against this project record their files, tests and evidence in the progress view. This view does not invent a git diff when the runtime has none.</p><button class="btn small" data-view="chat">Open chat</button></div>`;
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>${esc(viewMetaFor('code-changes')[0])}</h2><p>Prompt-linked change evidence for this project. Open a prompt in Progress for the authoritative files, tests and evidence trail.</p></div><button class="btn small" data-view="progress">Open Progress</button></div>${cards || empty}</div>`;
}

async function loadCodeTestsView() {
  if (!state.projectId) { $('#v3-view').innerHTML = sidebarProjectRequiredHtml('Choose a project to see Tests', 'Verification readiness is always project-scoped. Pick an explicit project first.'); return; }
  const readiness = await api('/api/v1/verification/readiness?projectId=' + encodeURIComponent(state.projectId));
  const m = readiness.metrics || {};
  const ac = m.acceptanceCriteria || {};
  const runsTotal = Number(m.runsTotal) || 0;
  const cards = `<div class="setting-grid">
    <div class="card"><div class="row"><span class="status st-${readiness.ready ? 'done' : 'blocked'}">${readiness.ready ? 'Ready by recorded facts' : 'Not ready'}</span></div><div class="muted small" style="margin-top:8px;">${(readiness.reasons || []).length ? readiness.reasons.map((x) => `<div>• ${esc(x)}</div>`).join('') : 'No blocking reasons recorded.'}</div></div>
    <div class="card"><div class="muted small">Verification runs</div><strong style="font-size:20px;">${Number(m.runsCompleted) || 0} / ${runsTotal} completed</strong><div class="muted small">${Number(m.findingsVerified) || 0} findings verified · ${Number(m.findingsOpen) || 0} open · ${Number(m.findingsAwaitingVerification) || 0} awaiting verification</div></div>
    <div class="card"><div class="muted small">Acceptance criteria</div><strong style="font-size:20px;">${Number(ac.verified) || 0} verified</strong><div class="muted small">pending ${Number(ac.pending) || 0} · failed ${Number(ac.failed) || 0} · blocked ${Number(ac.blocked) || 0}</div></div>
  </div>${runsTotal === 0 ? '<div class="empty" style="margin-top:12px;"><h3>No verification runs yet</h3><p>Independent verification runs record test findings and explicit independence. Start one from Verify Everything.</p></div>' : ''}`;
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>${esc(viewMetaFor('code-tests')[0])}</h2><p>Recorded test and verification readiness for this project. Boolean readiness comes from named evidence — not an arbitrary percentage score.</p></div><button class="btn small" data-view="verify">Open Verify Everything</button></div>${cards}</div>`;
}

const GAME_SUBVIEW_NOTES = {
  'game-overview': 'Original games from concept to playable builds. Every state below is recorded by the runtime; nothing here claims engine integration that has not run.',
  'game-gdd': 'Deterministic GDD drafts and owner approval. Approving a draft records intent — it is not a playable build.',
  'game-assets': 'Procedural, original, local creative studios. Open a game to create or review characters, worlds, animation, audio and cinematics.',
  'game-builds': 'Durable checkpointed local build jobs. Interrupted jobs resume from the last completed checkpoint; engine builds require an installed engine and verified integration.',
  'game-play': 'Playable slices and preview links. Use Play this game after active play defaults are set.',
  'game-workforce': 'Planned production roles per game. Planning metadata only — no hire, payment or execution claim.',
};
async function loadGameSubView(view) {
  const data = await api('/api/v1/game-studio/games' + projectQuery());
  const games = data.games || [];
  const meta = viewMetaFor(view);
  const cards = games.map((g) => {
    let actions = '';
    if (view === 'game-overview') actions = `<button class="btn small" data-game-open="${esc(g.id)}">Open GDD</button><button class="btn small ghost" data-view="game">Open Game Studio</button>`;
    else if (view === 'game-gdd') actions = `<button class="btn small" data-game-open="${esc(g.id)}">Open GDD v${esc(g.latestGdd?.version ?? '—')}</button><button class="btn small ghost" data-game-gdd="${esc(g.id)}">New GDD draft</button>`;
    else if (view === 'game-assets') actions = `<button class="btn small" data-game-studios="${esc(g.id)}">Creative studios</button>`;
    else if (view === 'game-builds') actions = `<button class="btn small" data-game-builds="${esc(g.id)}">Builds &amp; checkpoints</button>`;
    else if (view === 'game-play') actions = `<button class="btn small primary" data-game-play="${esc(g.id)}">Play this game</button><a class="btn small" href="/game/" target="_blank" rel="noopener">Open reference slice</a>`;
    else if (view === 'game-workforce') actions = `<button class="btn small" data-game-workforce="${esc(g.id)}">Workforce plan</button>`;
    return `<article class="card v6-game-card" style="margin-bottom:8px;padding:12px;">
      <div class="row"><span class="badge neutral">${esc(g.status || 'draft')}</span><strong style="flex:1;min-width:0;">${esc(g.name || 'Untitled game')}</strong><span class="muted small">GDD v${esc(g.latestGdd?.version ?? '—')} · ${esc(g.latestGdd?.status || 'draft')}</span></div>
      <p class="muted small" style="margin:7px 0 5px;">${esc(g.concept || '')}</p>
      <div class="muted small">${esc((g.platforms || []).join(', ') || 'no platforms')} · engine ${esc(g.engine || 'auto')}${g.engineProjectRef ? ` · Godot project ${esc(g.engineProjectRef)}` : ''}${g.engineExportRef ? ` · web export ${esc(g.engineExportRef)}` : ''}</div>
      <div class="row" style="margin-top:8px;">${actions}</div>
    </article>`;
  }).join('');
  const empty = `<div class="empty"><h3>No game projects yet</h3><p>Create a game project to record its GDD, assets, builds, playable slice and workforce plan.</p><button class="btn primary" data-game-new>＋ New game project</button></div>`;
  $('#v3-view').innerHTML = `<div class="view-inner wide v6-landing"><div class="view-title-row"><div><h2>${esc(meta[0])}</h2><p>${esc(meta[1])}</p></div><button class="btn small" data-game-new>＋ New game project</button></div><div class="v6-callout" style="margin-bottom:12px;">${esc(GAME_SUBVIEW_NOTES[view] || '')}</div>${cards || empty}</div>`;
}

async function loadCurrentView() {
  const el = $('#v3-view'); if (!el) return;
  if (!authContentAllowed()) return;
  el.innerHTML = '<div class="view-inner"><div class="empty"><h3>Loading…</h3><p>Reading the authoritative runtime state.</p></div></div>';
  try {
    if (state.view === 'home') await loadHome();
    else if (state.view === 'chat') await loadChat();
    else if (state.view === 'code') await loadCodeWorkspace();
    else if (state.view === 'game') await loadGameStudio();
    else if (state.view === 'goals') await loadGoalsView();
    else if (state.view === 'queue') await loadQueueView();
    else if (state.view === 'knowledge') await loadKnowledgeView();
    else if (state.view === 'code-files') await loadCodeFilesView();
    else if (state.view === 'code-changes') await loadCodeChangesView();
    else if (state.view === 'code-tests') await loadCodeTestsView();
    else if (state.view === 'game-overview' || state.view === 'game-gdd' || state.view === 'game-assets'
      || state.view === 'game-builds' || state.view === 'game-play' || state.view === 'game-workforce') await loadGameSubView(state.view);
    else if (state.view === 'backlog') await loadBacklog();
    else if (state.view === 'progress') await loadProgress();
    else if (state.view === 'actions') await loadActions();
    else if (state.view === 'agents') await loadAgents();
    else if (state.view === 'plugins') await loadPlugins();
    else if (state.view === 'artifacts') await loadArtifacts();
    else if (state.view === 'automations') await loadAutomations();
    else if (state.view === 'remote') await loadRemote();
    else if (state.view === 'settings') { renderSettings(); await refreshUpdatesForSettings(); }
    else if (state.view === 'objectives') await loadObjectives();
    else if (state.view === 'verify') await loadVerify();
    else if (state.view === 'traceability') await loadTraceability();
    else if (state.view === 'intelligence') await loadIntelligence();
    else if (state.view === 'missions') await loadMissions();
    else if (state.view === 'reality') await loadReality();
    else if (state.view === 'autopilot') await loadAutopilot();
    else if (state.view === 'handoffs') await loadHandoffs();
    else if (state.view === 'memory') await loadMemory();
    else if (state.view === 'specs') await loadSpecs();
    else if (state.view === 'graph') await loadGraph();
    else if (state.view === 'challenger') await loadChallenges();
    else if (state.view === 'templates') await loadTemplates();
    else if (state.view === 'modelevolution') await loadModelEvolution();
    else if (state.view === 'variants') await loadVariants();
    else if (state.view === 'synthetic') await loadSynthetic();
    else if (state.view === 'outcomes') await loadOutcomes();
    else if (state.view === 'market') await loadMarket();
    else if (state.view === 'design') await loadDesign();
    else if (state.view === 'previews') await loadPreviews();
    else if (state.view === 'compute') await loadCompute();
    else if (state.view === 'commercial') await loadCommercial();
    localizeRenderedView();
    if (sidebarModelAvailable()) renderSidebarModel();
  } catch (error) {
    if (!authContentAllowed()) return;
    el.innerHTML = `<div class="view-inner"><div class="empty"><h3>Could not load this view</h3><p>${esc(error.message)}</p><button class="btn" data-view="${esc(state.view)}">Retry</button></div></div>`;
  }
}
async function refreshBadges() {
  if (!authContentAllowed()) return;
  try {
    const data = await api('/api/v1/inbox' + projectQuery({ status: 'open' }));
    if (!authContentAllowed()) return;
    state.actionCounts = data.counts?.open || 0; renderNav();
  } catch { /* keep prior badge */ }
}

// ---------------------------------------------------------------------------
// Home — factual owner briefing
// ---------------------------------------------------------------------------
async function loadHome() {
  const data = await api('/api/v1/briefing' + projectQuery({ period: state.homePeriod }));
  const countCard = (label, value, category) => `<div class="card"><div class="row"><span class="status st-${category}">${esc(label)}</span><strong style="font-size:22px;margin-left:auto;">${Number(value) || 0}</strong></div></div>`;
  const list = (items, empty) => items.length ? items.map((p) => `<div class="card" style="margin-bottom:7px;padding:11px 13px;"><div class="row">${statusBadge(p.ownerCategory || categoryOf(p.status), p.status)}<strong>${esc(p.title)}</strong>${p.percent != null ? `<span class="muted small">${p.percent}% verified</span>` : '<span class="muted small">Assessing scope</span>'}${p.openActions ? `<span class="badge orange">${p.openActions} action</span>` : ''}<span class="growth"><button class="btn small ghost" data-open-progress="${esc(p.id)}">Open</button></span></div></div>`).join('') : `<div class="muted small" style="padding:8px 2px;">${esc(empty)}</div>`;
  const actions = data.sections.actions.length ? data.sections.actions.map((a) => `<div class="action-item"><div class="action-main"><div class="action-title">${esc(a.title)}</div><div class="action-detail">${esc(a.detail || 'Waiting for owner decision')}</div><div class="row"><span class="badge orange">${esc(a.kind)}</span><span class="muted small">${esc(fmtTime(a.createdAt))}</span><span class="growth"><button class="btn small primary" data-view="actions">Open Action Required</button></span></div></div></div>`).join('') : '<div class="muted small">Nothing is waiting for your decision.</div>';
  const scheduled = data.sections.scheduled.length ? data.sections.scheduled.map((p) => `<div class="row" style="padding:5px 0;"><span class="badge blue">scheduled</span><strong>${esc(p.title)}</strong><span class="growth muted small">${esc(fmtTime(p.scheduledFor))}</span></div>`).join('') : '<div class="muted small">No scheduled prompt is waiting.</div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide">
    <div class="view-title-row"><div><h2>Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening'}</h2><p>${esc(data.headline)}</p></div>
      <div class="row"><button class="btn small ${state.homePeriod === 'today' ? 'primary' : ''}" data-briefing-period="today">Today</button><button class="btn small ${state.homePeriod === 'week' ? 'primary' : ''}" data-briefing-period="week">This week</button><button class="btn small ${state.homePeriod === 'all' ? 'primary' : ''}" data-briefing-period="all">All time</button></div></div>
    <div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
      ${countCard('Done', data.counts.done, 'done')}${countCard('In Progress', data.counts.inProgress, 'in_progress')}${countCard('Blocked', data.counts.blocked, 'blocked')}${countCard('Pending', data.counts.pending, 'pending')}${countCard('Action Required From Me', data.counts.openActions, 'action_required')}
    </div>
    <div class="setting-grid" style="margin-top:12px;">
      <div class="card"><h3 style="margin-top:0;font:600 17px/1.25 Georgia, serif;">Waiting for you</h3>${actions}</div>
      <div class="card"><h3 style="margin-top:0;font:600 17px/1.25 Georgia, serif;">Completed since ${esc(data.since)}</h3>${list(data.sections.completed, 'No completed, evidence-backed work in this period.')}</div>
      <div class="card"><h3 style="margin-top:0;font:600 17px/1.25 Georgia, serif;">In progress</h3>${list(data.sections.inProgress, 'No active prompt in this period.')}</div>
      <div class="card"><h3 style="margin-top:0;font:600 17px/1.25 Georgia, serif;">Blocked</h3>${list(data.sections.blocked, 'No blocked work in this period.')}</div>
      <div class="card"><h3 style="margin-top:0;font:600 17px/1.25 Georgia, serif;">Scheduled next</h3>${scheduled}</div>
    </div>
    <div class="muted small" style="margin:11px 2px;">${esc(data.evidencePolicy)} Generated ${esc(fmtTime(data.generatedAt))} · period ${esc(data.period)}.</div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------
function welcomeHtml() {
  const suggestions = ['Plan the next valuable milestone', 'Summarize what changed today', 'Review a blocked task and propose next steps', 'Show me the evidence for recent completions'];
  return `<div class="welcome"><div class="welcome-mark">${renderShallLogo({ variant: 'mark', height: 48, decorative: true })}</div><h2>What should we work on?</h2>
    <p>Talk to your engineering workspace. Shall chooses the right agent and model, keeps the work durable, and shows evidence instead of unsupported progress claims.</p>
    <div class="suggestions">${suggestions.map((s) => `<button class="suggestion" data-suggestion="${esc(s)}">${esc(s)}</button>`).join('')}</div></div>`;
}
function renderMessage(m) {
  const isUser = true; // every prompt_run row stores an owner prompt; assistant output is rendered beneath it
  const acts = m.openActions ?? 0;
  const badge = statusBadge(categoryOf(m.status, acts), m.status);
  const time = fmtTime(m.created_at);
  const title = m.title ? `<span class="muted">${esc(m.title)}</span>` : '';
  const atts = (m.attachments || []).map((a) => `<span class="badge neutral">${esc(a.filename)}</span>`).join('');
  const goalChips = messageGoalChipsHtml(m);
  let output = '';
  if (m.output_text) {
    output = `<div dir="auto" class="rich-response">${m.output_html || esc(m.output_text)}</div>`;
  } else if (m.error) {
    output = `<div class="muted" dir="auto" style="color:var(--red);">${esc(m.error)}</div>`;
  } else if (['running','queued','waiting'].includes(m.status)) {
    const manualPending = m.status === 'waiting' && m.permission_mode === 'manual' && ['execute','autonomous'].includes(m.mode);
    output = manualPending ? '<div class="muted">Awaiting manual approval — review the action proposal in Action Required. Approve once or reject it there; nothing has executed yet.</div>' : `<div class="muted">${m.status === 'running' ? 'Working…' : m.status === 'waiting' ? 'Waiting for an available local model or capacity.' : 'Queued — the authoritative scheduler will pick this up.'}</div>`;
  } else if (m.status === 'cancelled') {
    output = `<div class="muted">Cancelled by owner.</div>`;
  } else {
    output = `<div class="muted">No response text recorded.</div>`;
  }
  const controls = `<div class="message-actions">
    ${['running','queued','waiting'].includes(m.status) ? `<button class="btn small ghost" data-cancel-prompt="${esc(m.id)}">Stop</button>` : ''}
    <button class="btn small ghost" data-open-progress="${esc(m.id)}">Progress &amp; evidence</button>
    ${m.status === 'waiting' && m.permission_mode === 'manual' && ['execute','autonomous'].includes(m.mode) ? '<button class="btn small primary" data-view="actions">Review proposal</button>' : ''}
    <button class="btn small ghost" data-message-actions="${esc(m.id)}">More</button></div>`;
  return `<div class="message user" data-message-id="${esc(m.id)}">
    <div class="bubble-user" dir="auto">${esc(m.prompt_text)}</div></div>
    <div class="message assistant"><div class="message-avatar" aria-hidden="true">◌</div><div class="assistant-body">
      <div class="message-meta">${badge}<span>${esc(time)}</span>${m.mode ? `<span class="muted">${esc(m.mode)}</span>` : ''}${m.model ? `<span class="muted">${esc(m.model)}</span>` : ''}${title}${atts}${goalChips}</div>
      ${output}${controls}</div></div>`;
}
function renderChat({ forceBottom = false } = {}) {
  if (!authContentAllowed()) return;
  const el = $('#v3-view'); el.className = 'view chat-view';
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  let body;
  if (!state.projectId) {
    body = '<div class="empty"><h3>Choose a project to start</h3><p>Use the project selector in the header or the sidebar. Your prompts are always bound to an explicit project.</p></div>';
  } else if (!state.messages.length) {
    body = welcomeHtml();
  } else {
    body = state.messages.map(renderMessage).join('');
  }
  el.innerHTML = `<div class="chat-shell">${conversationGoalHeaderHtml()}${body}</div>`;
  if (forceBottom || nearBottom) el.scrollTop = el.scrollHeight;
}
async function loadChat({ silent = false } = {}) {
  clearTimeout(state.chatTimer);
  if (state.view !== 'chat') return;
  if (!state.projectId) { renderChat(); restoreDraft(); scheduleChatPoll(); return; }
  if (!state.conversationId) { state.messages = []; if (!silent) renderChat(); restoreDraft(); scheduleChatPoll(); return; }
  try {
    const data = await api(`/api/v1/conversations/${encodeURIComponent(state.conversationId)}/messages?projectId=${encodeURIComponent(state.projectId)}`);
    if (!authContentAllowed()) return;
    state.messages = data.messages || []; state.conversation = data.conversation;
    renderChat();
    restoreDraft();
  } catch (error) {
    if (!silent) { state.messages = []; renderChat(); toast(error.message); }
  }
  scheduleChatPoll();
}
function scheduleChatPoll() {
  clearTimeout(state.chatTimer);
  if (state.view !== 'chat') return;
  const active = state.messages.some((m) => ['running','queued','waiting'].includes(m.status));
  state.chatTimer = setTimeout(() => { if (state.view === 'chat') loadChat({ silent: true }); }, active ? 1600 : 6000);
}
async function newChat() {
  if (!authContentAllowed() || !nav) return;
  rememberConversation(null); state.messages = []; state.pendingFiles = [];
  closeSidebar('navigate');
  const action = { type: 'navigate', conversationId: null, folderId: null, source: 'new-chat' };
  if (state.view !== 'chat') { action.experience = 'chat'; action.view = 'chat'; }
  const result = await navigateAction(action);
  if (result && !result.changed && state.view === 'chat') renderChat();
  renderConversationList(); restoreDraft();
  const ta = $('#v3-input'); if (ta) ta.focus();
}
async function openConversation(id) {
  if (!nav) return;
  closeSidebar('navigate');
  const action = { type: 'navigate', conversationId: id, source: 'conversation-list' };
  if (state.view !== 'chat') { action.experience = 'chat'; action.view = 'chat'; }
  const result = await navigateAction(action);
  if (!result) return;
  rememberConversation(id);
  await post(`/api/v1/conversations/${encodeURIComponent(id)}/read`, { projectId: state.projectId }).catch(() => {});
  await loadConversations(state.projectId);
  renderConversationList();
  if (!result.changed) await loadChat();
}
async function sendPrompt() {
  if (!authContentAllowed()) return;
  const ta = $('#v3-input'); const text = ta.value.trim(); if (!text) return;
  if (text.startsWith('/')) { if (await handleSlash(text)) return; }
  if (state.view === 'game') { await createGameFromPrompt(text); return; }
  if (!state.projectId) { toast('Choose an explicit project first.'); return; }
  const button = $('#v3-send'); button.disabled = true;
  try {
    const attachmentIds = [];
    for (const file of state.pendingFiles) {
      const fd = new FormData(); fd.append('file', file, file.name); fd.append('projectId', state.projectId);
      const uploaded = await api('/api/v1/attachments', { method: 'POST', body: fd });
      attachmentIds.push(uploaded.id);
    }
    const queueMode = $('#v3-queue-mode')?.value || 'now';
    const scheduledRaw = $('#v3-schedule-at')?.value || '';
    let scheduledFor = null;
    if (queueMode === 'schedule') {
      if (!scheduledRaw) { toast('Choose a date and time to schedule this prompt.'); return; }
      const when = new Date(scheduledRaw); if (Number.isNaN(when.getTime())) { toast('Invalid schedule date.'); return; }
      scheduledFor = when.toISOString();
    }
    const commandId = state.pendingCommand?.text === text ? state.pendingCommand.id
      : (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : 'cmd_' + Date.now() + '_' + Math.random().toString(36).slice(2));
    state.pendingCommand = { text, id: commandId };
    const payload = {
      projectId: state.projectId, conversationId: state.conversationId, promptText: text,
      title: text.split('\n')[0].slice(0, 100), mode: $('#v3-mode').value,
      priority: 'medium', attachmentIds, scheduledFor,
      permissionMode: state.permissionMode || 'auto', permissionGrantId: state.permissionGrant?.id || null,
      modelId: $('#v3-model')?.value || null,
      queueOnly: queueMode === 'backlog', requestedRole: $('#v3-agent-select')?.value || null,
      goalId: selectedGoal()?.id || null,
      commandId,
    };
    const created = await post('/api/v1/prompts', payload);
    state.pendingCommand = null;
    // Goal choice is explicit for this prompt only — clear it once the prompt exists.
    state.goalSelectionId = null;
    renderGoalButton();
    const createdConversationId = created.conversationId || state.conversationId || null;
    clearTimeout(state.draftTimer);
    ta.value = ''; autosize();
    state.pendingFiles = []; renderAttachChips();
    localStorage.removeItem(draftKey(state.primaryTab, state.projectId, state.conversationId));
    if (createdConversationId) rememberConversation(createdConversationId);
    await loadConversations(state.projectId);
    if (createdConversationId && createdConversationId !== state.conversationId) {
      await navigateAction({ type: 'navigate', ...(state.view !== 'chat' ? { experience: 'chat', view: 'chat' } : {}), conversationId: createdConversationId, source: 'composer' });
    } else if (state.view !== 'chat') {
      await navigateAction({ type: 'navigate', experience: 'chat', view: 'chat', source: 'composer' });
    } else await loadChat({ forceBottom: true });
    await loadQueueTray({ silent: true }).catch(() => {});
    toast(created.approvalRequired ? 'Manual proposal submitted — review it in Action Required. Nothing has executed yet.' : queueMode === 'backlog' ? 'Saved to backlog as waiting work.' : scheduledFor ? 'Scheduled for ' + fmtTime(scheduledFor) : 'Sent to the authoritative scheduler.');
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}
async function handleSlash(text) {
  const cmd = text.trim().split(/\s+/)[0].toLowerCase();
  const modes = { '/ask': 'ask', '/think': 'think', '/plan': 'plan', '/execute': 'execute', '/review': 'review', '/research': 'research', '/discuss': 'discuss', '/autonomous': 'autonomous' };
  if (modes[cmd]) { $('#v3-mode').value = modes[cmd]; $('#v3-input').value = ''; autosize(); toast('Mode: ' + modes[cmd] + ' — ' + MODE_HELP[modes[cmd]]); $('#v3-input').focus(); return true; }
  const simple = {
    '/new': () => newChat(), '/backlog': () => setView('backlog'), '/progress': () => setView('progress'),
    '/blocked': async () => { state.progressFilters = new Set(['blocked']); await setView('progress'); },
    '/actions': () => setView('actions'), '/remote': () => setView('remote'), '/agents': () => setView('agents'),
    '/plugins': () => setView('plugins'), '/artifacts': () => setView('artifacts'), '/help': () => openPalette(),
    '/status': () => setView('settings'), '/cost': () => { location.href = '/classic#cost'; },
  };
  if (simple[cmd]) { $('#v3-input').value = ''; autosize(); await simple[cmd](); return true; }
  if (['/queue','/parallel','/delegate','/assign','/models','/artifacts'].includes(cmd)) {
    toast(cmd + ' is available from the backlog, model and assignment controls. Use plain text to submit it as an instruction.'); return true;
  }
  return false;
}
function renderAttachChips() {
  $('#v3-attach-chips').innerHTML = state.pendingFiles.map((f, i) => `<span class="attach-chip">▣ ${esc(f.name)} <button data-remove-file="${i}" aria-label="Remove ${esc(f.name)}">✕</button></span>`).join('');
}
async function cancelPrompt(id) {
  try { await post(`/api/v1/prompts/${encodeURIComponent(id)}/cancel`, { projectId: state.projectId }); toast('Cancellation requested.'); await loadChat(); }
  catch (error) { toast(error.message); }
}

// ---------------------------------------------------------------------------
// V6.5 §3/§4 — live inline prompt queue tray + first-class Goal affordances.
// The tray sits immediately above the composer (injected into the existing
// #v3-composer-wrap so the static shell stays untouched) and is shared by the
// Chat / Code / Game Studio experiences. Every mutation calls an existing
// runtime route with the explicit projectId; a Goal selection for the next
// prompt is explicit, never persisted and never carried to a later prompt.
// ---------------------------------------------------------------------------
let queueCommandSeq = 0;
function queueCommandId() {
  try { if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID(); } catch { /* fall through */ }
  queueCommandSeq += 1;
  return `qcmd_${Date.now()}_${queueCommandSeq}`;
}
function queueActive(row) { return Boolean(row) && ['running', 'queued', 'waiting'].includes(row.status) && !row.tombstoned; }
function queueRowById(id) { return (state.queueItems || []).find((row) => row.id === id) || null; }
function queueOrderedItems() {
  const rank = { running: 0, queued: 1, waiting: 1 };
  return [...(state.queueItems || [])].sort((a, b) => {
    const ra = rank[a.status] ?? 2, rb = rank[b.status] ?? 2;
    if (ra !== rb) return ra - rb;
    if (a.status === 'running' || b.status === 'running') {
      if (a.status === 'running' && b.status === 'running') return String(a.created_at || '').localeCompare(String(b.created_at || ''));
      return a.status === 'running' ? -1 : 1;
    }
    const pa = Number.isFinite(Number(a.queuePosition)) ? Number(a.queuePosition) : 1e9;
    const pb = Number.isFinite(Number(b.queuePosition)) ? Number(b.queuePosition) : 1e9;
    if (pa !== pb) return pa - pb;
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  });
}
const QUEUE_STATUS_CATEGORY = { running: 'in_progress', queued: 'pending', waiting: 'pending' };
function queueStatusBadge(status) {
  const cat = QUEUE_STATUS_CATEGORY[status] || 'pending';
  return `<span class="status st-${cat}" data-queue-status="${esc(status)}">${esc(RAW_STATUS[status] || status)}</span>`;
}
function queueCountsText(counts) {
  const running = Math.max(0, Number(counts?.running) || 0);
  const queued = Math.max(0, Number(counts?.queued) || 0);
  const waiting = Math.max(0, Number(counts?.waiting) || 0);
  const parts = [`${running} running`, `${queued + waiting} queued`];
  if (waiting > 0) parts.push(`${waiting} waiting`);
  return parts.join(' · ');
}
function queueTitle(row) {
  const t = row?.title || String(row?.prompt_text || '').trim().split('\n')[0] || row?.id || 'Prompt';
  return String(t).slice(0, 140);
}
function queuePreview(row) {
  const text = String(row?.prompt_text || '').replace(/\r\n/g, '\n');
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}
function queueModelLabel(row) {
  if (!row) return '';
  let capacity = null;
  try { capacity = row.capacity_json ? JSON.parse(row.capacity_json) : null; } catch { capacity = null; }
  const name = row.requested_model_id || capacity?.modelIdentifier || capacity?.identifier || capacity?.modelId || null;
  return name ? String(name) : 'AUTO';
}
function queueAttachmentsHtml(row) {
  const atts = Array.isArray(row?.attachments) ? row.attachments : [];
  if (!atts.length) return '<span class="muted small">None</span>';
  return atts.map((a) => `<span class="badge neutral">${esc(a.filename || a.name || 'attachment')}</span>`).join(' ');
}
function queueReasonsHtml(reasons, { empty = '' } = {}) {
  const list = Array.isArray(reasons) ? reasons : [];
  if (!list.length) return empty ? `<div class="muted small">${esc(empty)}</div>` : '';
  return `<ul class="queue-reasons" aria-label="Blocking reasons">${list.map((r) => `<li><code>${esc(r.code || 'blocked')}</code> <span>${esc(r.message || 'blocked')}</span>${r.goalTitle ? ` <span class="muted">· Goal: ${esc(r.goalTitle)}</span>` : ''}</li>`).join('')}</ul>`;
}
function apiErrorReasonsText(data) {
  const reasons = [...(Array.isArray(data?.reasons) ? data.reasons : []), ...(Array.isArray(data?.details?.blockers) ? data.details.blockers : [])];
  return reasons.map((r) => `${r.code || 'blocked'}${r.message ? ' — ' + r.message : ''}`).join('; ');
}
function apiErrorText(error) {
  const base = (error && (error.message || error.code)) || 'Request failed';
  const extra = apiErrorReasonsText(error?.data);
  return extra ? `${base}: ${extra}` : base;
}

// --- Goal state / badges (text + shape, never colour alone) -----------------
const GOAL_STATE_LABELS = { draft: 'Draft', active: 'Active', pausing: 'Pausing', paused: 'Paused', waiting: 'Waiting', blocked: 'Blocked', needs_action: 'Needs action', verifying: 'Verifying', completed: 'Completed', cancelled: 'Cancelled', archived: 'Archived', deleted: 'Deleted' };
const GOAL_STATE_CATEGORY = { draft: 'pending', active: 'in_progress', pausing: 'in_progress', paused: 'pending', waiting: 'pending', blocked: 'blocked', needs_action: 'action_required', verifying: 'in_progress', completed: 'done', cancelled: 'cancelled', archived: 'pending', deleted: 'pending' };
function goalStateText(goalOrState) {
  const s = typeof goalOrState === 'string' ? goalOrState : goalOrState?.state;
  return (typeof goalOrState === 'object' && goalOrState?.stateLabel) || GOAL_STATE_LABELS[s] || s || 'Goal';
}
function goalStateCategory(goalOrState) {
  const s = typeof goalOrState === 'string' ? goalOrState : goalOrState?.state;
  return GOAL_STATE_CATEGORY[s] || 'pending';
}
function goalBadgeHtml(goalOrState) {
  const state = typeof goalOrState === 'string' ? goalOrState : goalOrState?.state;
  return `<span class="status st-${goalStateCategory(goalOrState)}" data-goal-state="${esc(state || 'unknown')}" title="Goal status">${esc(goalStateText(goalOrState))}</span>`;
}
function goalPercentText(progress) {
  if (!progress) return 'Progress not loaded';
  if (progress.assessing || progress.percent === null || progress.percent === undefined) return 'Assessing scope';
  return `${Number(progress.percent)}% verified`;
}
function goalProgressHtml(progress, { label = 'Goal verified progress', compact = false } = {}) {
  const pct = Number(progress?.percent);
  const value = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  return `<div class="goal-progress${compact ? ' compact' : ''}"><div class="progress-bar" role="progressbar" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Number.isFinite(pct) ? value : 0}"${progress?.assessing ? ' aria-valuetext="Assessing scope"' : ''}><i style="width:${value}%"></i></div><span class="muted small">${esc(goalPercentText(progress))}</span></div>`;
}
function selectedGoal() { return (state.goals || []).find((g) => g.id === state.goalSelectionId) || null; }
function conversationGoals() {
  if (!state.conversationId) return [];
  return (state.goals || []).filter((g) => (Array.isArray(g.attachments) ? g.attachments : []).some((a) => a && a.conversationId === state.conversationId && !a.detachedAt));
}
function projectRunFor(id) { return (state.projectRuns || []).find((r) => r.id === id) || null; }
function goalsForMessage(m) {
  const run = projectRunFor(m?.id);
  if (run && Array.isArray(run.goals)) return run.goals;
  if (m && Array.isArray(m.goals)) return m.goals;
  return [];
}
function goalQuickStateButtonHtml(goal) {
  if (goal.state === 'draft') return `<button type="button" class="btn small" data-goal-activate="${esc(goal.id)}">Activate</button>`;
  if (goal.state === 'paused') return `<button type="button" class="btn small" data-goal-resume="${esc(goal.id)}">Resume</button>`;
  if (['active', 'waiting', 'blocked', 'needs_action', 'verifying', 'pausing'].includes(goal.state)) return `<button type="button" class="btn small" data-goal-pause="${esc(goal.id)}">Pause</button>`;
  return '';
}
function goalConversationStripHtml(goal) {
  return `<div class="goal-strip goal-strip-conversation" role="group" aria-label="Conversation goal">
    <span class="goal-strip-kicker">Conversation goal</span>
    ${goalBadgeHtml(goal)}
    <button type="button" class="goal-strip-title" data-goal-open="${esc(goal.id)}" title="Open goal details">${esc(goal.title)}</button>
    <span class="muted small goal-strip-progress">${esc(goalPercentText(goal.progress))}</span>
    ${goalQuickStateButtonHtml(goal)}
    <button type="button" class="btn small ghost" data-goal-progress="${esc(goal.id)}">Progress &amp; proof</button>
    <button type="button" class="btn small ghost" data-goal-edit="${esc(goal.id)}">Edit</button>
    <button type="button" class="btn small ghost" data-goal-detach-conversation="${esc(goal.id)}">Detach</button>
    <button type="button" class="btn small danger" data-goal-delete="${esc(goal.id)}">Delete</button>
  </div>`;
}
function composerGoalStripHtml() {
  const parts = [];
  const sel = selectedGoal();
  if (sel) parts.push(`<div class="goal-strip goal-strip-selection" role="group" aria-label="Goal for the next prompt">
    <span class="goal-strip-kicker">Next prompt goal</span>
    ${goalBadgeHtml(sel)}
    <button type="button" class="goal-strip-title" data-goal-open="${esc(sel.id)}" title="Open goal details">${esc(sel.title)}</button>
    <span class="muted small goal-strip-progress">${esc(goalPercentText(sel.progress))}</span>
    ${goalQuickStateButtonHtml(sel)}
    <button type="button" class="btn small ghost" data-goal-pick="next">Change</button>
    <button type="button" class="btn small ghost" data-goal-clear>Clear</button>
    <span class="muted small goal-strip-hint">This prompt only — not carried over.</span>
  </div>`);
  for (const goal of conversationGoals()) parts.push(goalConversationStripHtml(goal));
  return parts.join('');
}
function conversationGoalHeaderHtml() {
  if (!state.conversationId) return '';
  const conv = conversationGoals();
  return `<div class="conversation-goal-header" role="group" aria-label="Conversation goal">
    ${conv.map(goalConversationStripHtml).join('')}
    <button type="button" class="btn small ghost goal-header-set" data-goal-pick="conversation">${conv.length ? 'Add another goal…' : '◎ Set a goal for this conversation…'}</button>
  </div>`;
}
function messageGoalChipsHtml(m) {
  const goals = goalsForMessage(m);
  if (!goals.length) return '';
  return goals.map((g) => `<span class="prompt-goal-chip">${goalBadgeHtml(g)}<button type="button" class="goal-chip-title" data-goal-open="${esc(g.id)}" title="Open goal details">◎ ${esc(g.title)}</button><span class="muted small">${esc(goalPercentText(g.progress))}</span></span>`).join('');
}

// --- Composer-adjacent UI: injection + delegated events ---------------------
function ensureQueueUi() {
  let box = $('#v3-queue-ui');
  if (!box) {
    const wrap = $('#v3-composer-wrap');
    if (!wrap) return null;
    box = document.createElement('div');
    box.id = 'v3-queue-ui'; box.className = 'queue-ui';
    const composer = wrap.querySelector ? wrap.querySelector('.composer') : null;
    try {
      if (composer && composer.parentNode === wrap) wrap.insertBefore(box, composer);
      else if (wrap.firstChild) wrap.insertBefore(box, wrap.firstChild);
      else wrap.appendChild(box);
    } catch { /* DOM shims have no layout */ }
  }
  bindQueueUi();
  ensureComposerGoalButton();
  return box;
}
function ensureComposerGoalButton() {
  if ($('#v3-goal-button')) return;
  const bar = document.querySelector('#v3-composer .composer-left') || document.querySelector('.composer-left');
  if (!bar) return;
  const btn = document.createElement('button');
  btn.type = 'button'; btn.id = 'v3-goal-button'; btn.className = 'btn small ghost goal-button';
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.textContent = '◎ Goal';
  btn.addEventListener('click', () => { openGoalPickerModal({ mode: 'next' }).catch(() => {}); });
  bar.appendChild(btn);
  renderGoalButton();
}
function renderGoalButton() {
  const btn = $('#v3-goal-button'); if (!btn) return;
  const sel = selectedGoal();
  btn.textContent = sel ? `◎ Goal · ${String(sel.title || 'Goal').slice(0, 32)}` : '◎ Goal';
  btn.setAttribute('aria-label', sel ? `Goal for the next prompt: ${sel.title}. Choose or change goal` : 'Set a goal for the next prompt');
  btn.setAttribute('title', 'Set or choose a Goal for the next prompt');
}
function bindQueueUi() {
  if (state.queueUiBound) return;
  const box = $('#v3-queue-ui'); if (!box) return;
  state.queueUiBound = true;
  box.addEventListener('click', handleQueueUiClick);
  box.addEventListener('input', handleQueueUiInput);
  box.addEventListener('keydown', handleQueueUiKeydown);
}
function handleQueueUiClick(e) {
  const target = e.target;
  const t = target && target.closest ? target.closest('button, [data-queue-expand]') : null;
  if (!t) return;
  const d = t.dataset || {};
  if (d.queueToggle !== undefined) { state.queueOpen = !state.queueOpen; renderQueueUi(); return; }
  if (d.queueExpand) { const id = d.queueExpand; if (state.queueExpanded.has(id)) state.queueExpanded.delete(id); else state.queueExpanded.add(id); renderQueueUi(); return; }
  if (d.queueEdit) { beginQueueEdit(d.queueEdit); return; }
  if (d.queueEditCancel !== undefined) { state.queueEdit = null; renderQueueUi(); return; }
  if (d.queueEditSave !== undefined) { saveQueueEdit().catch(() => {}); return; }
  if (d.queueMd) { applyQueueMarkdown(d.queueMd); return; }
  if (d.queueDelete) { openQueueDeleteModal(d.queueDelete); return; }
  if (d.queueUndo !== undefined) { undoQueueDelete().catch(() => {}); return; }
  if (d.queueSendNow) { queueSendNow(d.queueSendNow, 'block').catch(() => {}); return; }
  if (d.queueNoticeDismiss !== undefined) { state.queueNotice = null; renderQueueUi(); return; }
  if (d.queueFollowup !== undefined) { submitQueueFallback('followup').catch(() => {}); return; }
  if (d.queueDuplicate !== undefined) { submitQueueFallback('duplicate').catch(() => {}); return; }
  handleGoalActionClick(t);
}
function handleQueueUiInput(e) {
  const edit = state.queueEdit; if (!edit) return;
  const id = e.target?.id;
  if (id === 'queue-edit-text') edit.text = e.target.value;
  else if (id === 'queue-edit-title') edit.title = e.target.value;
}
function handleQueueUiKeydown(e) {
  const id = e.target?.id;
  if (e.key === 'Escape' && state.queueEdit) { e.preventDefault(); state.queueEdit = null; renderQueueUi(); return; }
  if (e.key === 'Enter' && id === 'queue-edit-title') { e.preventDefault(); return; }
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && state.queueEdit && ['queue-edit-text', 'queue-edit-title'].includes(id)) { e.preventDefault(); saveQueueEdit().catch(() => {}); }
}
function handleGoalActionClick(t) {
  const d = t?.dataset || {};
  if (d.goalOpen) { openGoalDetailModal(d.goalOpen).catch(() => {}); return true; }
  if (d.goalPick !== undefined) {
    const mode = d.goalPick === 'conversation' ? 'conversation' : d.goalPick === 'prompt' ? 'prompt' : 'next';
    openGoalPickerModal({ mode, promptRunId: d.promptId || null, conversationId: state.conversationId || null }).catch(() => {});
    return true;
  }
  if (d.goalClear !== undefined) { chooseGoalForNextPrompt(null); return true; }
  if (d.goalPause) { goalAction(d.goalPause, 'pause').catch(() => {}); return true; }
  if (d.goalResume) { goalAction(d.goalResume, 'resume').catch(() => {}); return true; }
  if (d.goalActivate) { goalAction(d.goalActivate, 'activate').catch(() => {}); return true; }
  if (d.goalEdit) { openGoalEditModal(d.goalEdit).catch(() => {}); return true; }
  if (d.goalProgress) { openGoalProgressModal(d.goalProgress).catch(() => {}); return true; }
  if (d.goalDelete) { openGoalDeleteModal(d.goalDelete); return true; }
  if (d.goalDetachConversation) { detachGoal(d.goalDetachConversation, { conversationId: state.conversationId }).catch(() => {}); return true; }
  if (d.goalDetachPrompt) { detachGoal(d.goalDetachPrompt, { promptRunId: d.promptId }).catch(() => {}); return true; }
  return false;
}
function handleModalGoalClick(e) {
  const target = e.target;
  const t = target && target.closest ? target.closest('button') : null; if (!t) return;
  const d = t.dataset || {};
  if (d.goalUse !== undefined) { chooseGoalForNextPrompt(d.goalUse || null); return; }
  if (d.goalAttachConversation) { attachGoalToConversation(d.goalAttachConversation).catch(() => {}); return; }
  if (d.goalAttachPrompt) { attachGoalToPrompt(d.goalAttachPrompt, d.promptId).catch(() => {}); return; }
  if (d.goalNew !== undefined) { state.goalCreateContext = state.goalPickerContext || { mode: 'next' }; openGoalCreateModal(); return; }
  if (d.goalPickerClose !== undefined) { closeModal(); return; }
  handleGoalActionClick(t);
}

// --- Rendering: queue tray ---------------------------------------------------
function queueRowDetailHtml(row) {
  const goals = Array.isArray(row.goals) ? row.goals : [];
  const goalHtml = goals.length
    ? goals.map((g) => `<div class="queue-goal-row">${goalBadgeHtml(g)} <button type="button" class="goal-strip-title" data-goal-open="${esc(g.id)}">${esc(g.title)}</button> <span class="muted small">${esc(goalPercentText(g.progress))}</span> ${goalQuickStateButtonHtml(g)} <button type="button" class="btn small ghost" data-goal-detach-prompt="${esc(g.id)}" data-prompt-id="${esc(row.id)}">Detach</button></div>`).join('')
    : '<span class="muted small">No Goal attached.</span>';
  const blockers = ['queued', 'waiting'].includes(row.status) ? (row.blockedReasons || []) : [];
  return `<div class="queue-row-detail" id="queue-detail-${esc(row.id)}"${state.queueExpanded.has(row.id) ? '' : ' hidden'}>
    <div class="queue-detail-label">Prompt</div>
    <div class="queue-detail-prompt" dir="auto">${esc(row.prompt_text || '')}</div>
    <dl class="queue-facts">
      <div><dt>Attachments</dt><dd>${queueAttachmentsHtml(row)}</dd></div>
      <div><dt>Goal</dt><dd>${goalHtml}</dd></div>
      <div><dt>Model</dt><dd>${esc(queueModelLabel(row))}</dd></div>
      <div><dt>Mode</dt><dd>${esc(row.mode || '—')}${row.permission_mode ? ` · ${esc(row.permission_mode)}` : ''}</dd></div>
      <div><dt>Revision</dt><dd>${esc(row.version ?? 1)}</dd></div>
    </dl>
    <div class="queue-detail-label">Blocking reasons</div>
    ${queueReasonsHtml(blockers, { empty: ['queued', 'waiting'].includes(row.status) ? 'No blocking reasons reported by the runtime.' : 'Not applicable — the prompt is already running.' })}
  </div>`;
}
function queueRowHtml(row, index) {
  if (state.queueEdit && state.queueEdit.id === row.id) return `<li class="queue-row queue-row-editing" data-queue-row="${esc(row.id)}">${queueEditHtml()}</li>`;
  const expanded = state.queueExpanded.has(row.id);
  const canMutate = row.status !== 'running';
  return `<li class="queue-row" data-queue-row="${esc(row.id)}" data-queue-status="${esc(row.status)}">
    <div class="queue-row-head">
      <span class="queue-order" aria-label="Queue position ${index + 1}">#${index + 1}</span>
      ${queueStatusBadge(row.status)}
      <button type="button" class="queue-row-toggle" data-queue-expand="${esc(row.id)}" aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="queue-detail-${esc(row.id)}" title="Show prompt details"><span class="queue-row-title">${esc(queueTitle(row))}</span></button>
      <span class="queue-row-model muted small">${esc(queueModelLabel(row))}</span>
    </div>
    <div class="queue-row-preview" dir="auto">${esc(queuePreview(row))}</div>
    <div class="queue-row-actions">
      <button type="button" class="btn small" data-queue-edit="${esc(row.id)}"${canMutate ? '' : ' disabled'}>Edit</button>
      <button type="button" class="btn small" data-queue-send-now="${esc(row.id)}"${canMutate ? '' : ' disabled'}>Send now</button>
      <button type="button" class="btn small danger" data-queue-delete="${esc(row.id)}"${canMutate ? '' : ' disabled'}>Delete</button>
      ${row.status === 'running' ? '<span class="muted small">Running — never edited in place.</span>' : ''}
    </div>
    ${queueRowDetailHtml(row)}
  </li>`;
}
function queueUndoHtml() {
  const u = state.queueUndo; if (!u) return '';
  return `<div class="queue-undo" role="status" aria-live="polite"><span>Removed “${esc(u.title || u.id)}” from the queue.</span><button type="button" class="btn small primary" data-queue-undo>Undo</button></div>`;
}
function queueNoticeHtml() {
  const n = state.queueNotice; if (!n) return '';
  return `<div class="queue-notice ${esc(n.tone || 'info')}" role="status" aria-live="polite"><span>${esc(n.text)}</span><button type="button" class="btn small ghost" data-queue-notice-dismiss aria-label="Dismiss queue notice">✕</button></div>`;
}
function queueTrayHtml() {
  const items = queueOrderedItems();
  const rows = items.map((row, i) => queueRowHtml(row, i)).join('');
  const standaloneEdit = state.queueEdit && !items.some((r) => r.id === state.queueEdit.id);
  const hasContent = items.length > 0 || Boolean(state.queueEdit) || Boolean(state.queueUndo) || Boolean(state.queueNotice) || Boolean(state.queueError);
  if (!hasContent) return '';
  const open = state.queueOpen;
  return `<section class="queue-tray" aria-label="Live prompt queue">
    <button type="button" class="queue-tray-toggle" data-queue-toggle aria-expanded="${open ? 'true' : 'false'}" aria-controls="v3-queue-rows">
      <span class="queue-tray-kicker">Queue</span>
      <span class="queue-tray-counts" role="status" aria-live="polite">${esc(queueCountsText(state.queueCounts))}</span>
      <span class="queue-tray-chevron" aria-hidden="true">${open ? '▾' : '▸'}</span>
    </button>
    ${queueUndoHtml()}${queueNoticeHtml()}
    ${state.queueError ? `<div class="queue-notice error" role="status">${esc(state.queueError)}</div>` : ''}
    <div id="v3-queue-rows" class="queue-rows"${open ? '' : ' hidden'}>
      ${standaloneEdit ? `<div class="queue-row queue-row-editing">${queueEditHtml()}</div>` : ''}
      ${rows ? `<ol class="queue-list">${rows}</ol>` : (state.queueEdit ? '' : '<div class="muted small queue-empty">No queued or running prompts in this project.</div>')}
    </div>
  </section>`;
}
function renderQueueUi() {
  renderGoalButton();
  if (typeof renderToolsPickerHost === 'function') renderToolsPickerHost();
  const box = $('#v3-queue-ui'); if (!box) return;
  if (!authContentAllowed()) { box.innerHTML = ''; box.hidden = true; return; }
  const html = composerGoalStripHtml() + queueTrayHtml();
  box.innerHTML = html;
  box.hidden = html.length === 0;
  if (sidebarModelAvailable()) renderSidebarModel();
}

// --- Data loading: queue + goals ---------------------------------------------
function queueCountsFromData(data, items) {
  const fallback = { running: 0, queued: 0, waiting: 0 };
  for (const row of items) if (fallback[row.status] !== undefined) fallback[row.status] += 1;
  const pick = (value, fb) => (value === undefined || value === null || Number.isNaN(Number(value))) ? fb : Math.max(0, Number(value));
  return { running: pick(data?.running, fallback.running), queued: pick(data?.queued, fallback.queued), waiting: pick(data?.waiting, fallback.waiting) };
}
async function loadQueueTray({ silent = false } = {}) {
  if (!authContentAllowed()) return;
  clearTimeout(state.queueTimer); state.queueTimer = null;
  const projectId = state.projectId;
  if (!projectId) {
    state.projectRuns = []; state.queueItems = []; state.queueCounts = { running: 0, queued: 0, waiting: 0 }; state.queueLoaded = true;
    if (!state.queueEdit) renderQueueUi(); else renderGoalButton();
    return;
  }
  try {
    const data = await api('/api/v1/prompts' + projectQuery({ limit: '200' }));
    if (!authContentAllowed() || state.projectId !== projectId) return;
    const runs = Array.isArray(data?.runs) ? data.runs : [];
    state.projectRuns = runs;
    state.queueItems = runs.filter(queueActive);
    state.queueCounts = queueCountsFromData(data, state.queueItems);
    state.queueLoaded = true; state.queueError = null;
    if (state.queueUndo?.expiresAt && Date.now() > Date.parse(state.queueUndo.expiresAt)) {
      state.queueUndo = null;
      state.queueNotice = { tone: 'info', text: 'The Undo window expired — the deleted prompt stays deleted.' };
    }
    if (!state.queueEdit) renderQueueUi(); else renderGoalButton();
    if (state.view === 'chat') renderChat();
  } catch (error) {
    if (error?.code === 'auth/epoch-changed') return;
    state.queueError = error.message || 'Could not load the queue.';
    if (!silent) toast(state.queueError);
    if (!state.queueEdit) renderQueueUi();
  }
  scheduleQueuePoll();
}
function scheduleQueuePoll() {
  clearTimeout(state.queueTimer); state.queueTimer = null;
  if (!authContentAllowed()) return;
  if (!nav || !EXPERIENCE_IDS.includes(state.view)) return;
  const active = (state.queueItems || []).some((row) => ['running', 'queued', 'waiting'].includes(row.status));
  state.queueTimer = setTimeout(() => {
    state.queueTimer = null;
    if (!authContentAllowed()) return;
    if (!nav || !EXPERIENCE_IDS.includes(state.view)) return;
    loadQueueTray({ silent: true }).catch(() => {});
  }, active ? 1800 : 7000);
}
async function loadGoals({ silent = true } = {}) {
  if (!authContentAllowed()) return;
  const projectId = state.projectId;
  if (!projectId) { state.goals = []; if (!state.queueEdit) renderQueueUi(); else renderGoalButton(); if (state.view === 'chat') renderChat(); return; }
  try {
    const data = await api('/api/v1/goals' + projectQuery({ includeArchived: '1' }));
    if (!authContentAllowed() || state.projectId !== projectId) return;
    state.goals = Array.isArray(data?.items) ? data.items : [];
    state.goalsLoaded = true;
    if (state.goalSelectionId && !state.goals.some((g) => g.id === state.goalSelectionId)) state.goalSelectionId = null;
    if (!state.queueEdit) renderQueueUi(); else renderGoalButton();
    if (state.view === 'chat') renderChat();
  } catch (error) {
    if (error?.code === 'auth/epoch-changed') return;
    if (!silent) toast(error.message);
  }
}
async function refreshQueueContext() {
  if (!authContentAllowed()) return;
  if (!EXPERIENCE_IDS.includes(state.view) || !state.projectId) { renderQueueUi(); return; }
  await Promise.all([loadGoals({ silent: true }), loadQueueTray({ silent: true })]);
}
async function reloadQueueAfterAction({ chat = true } = {}) {
  await loadQueueTray({ silent: true }).catch(() => {});
  if (chat && state.view === 'chat') await loadChat({ silent: true }).catch(() => {});
}

// --- Queue inline edit --------------------------------------------------------
function beginQueueEdit(id) {
  const row = queueRowById(id); if (!row) { toast('This prompt is no longer in the active queue.'); return; }
  if (row.status === 'running') { toast('Running prompts cannot be edited in place.'); return; }
  state.queueEdit = {
    id, title: row.title || '', text: row.prompt_text || '', revision: Number(row.version ?? 1),
    mode: row.mode || 'ask', priority: row.priority || 'medium', permissionMode: row.permission_mode || 'auto',
    modelId: row.requested_model_id || null, conversationId: row.conversation_id || null,
    busy: false, notice: null, fallback: null,
  };
  state.queueNotice = null;
  state.queueExpanded.add(id);
  renderQueueUi();
}
function queueEditHtml() {
  const edit = state.queueEdit;
  const notice = edit.notice ? `<div class="queue-edit-notice ${esc(edit.notice.tone || 'info')}" role="status" aria-live="polite">${esc(edit.notice.text)}</div>` : '';
  const toolbar = [['bold', 'B', 'Bold'], ['italic', 'I', 'Italic'], ['heading', 'H', 'Heading'], ['bullet', '• List', 'Bulleted list'], ['number', '1. List', 'Numbered list'], ['code', '`code`', 'Inline code'], ['codeblock', '```', 'Code block'], ['quote', '❝', 'Blockquote']]
    .map(([cmd, label, title]) => `<button type="button" class="queue-md-btn" data-queue-md="${cmd}" title="${title}" aria-label="${title}">${label}</button>`).join('');
  const fallback = edit.fallback ? `<div class="queue-edit-fallback" role="group" aria-label="Claimed prompt fallback">
      <div class="muted small">This prompt can no longer be edited in place (${esc(edit.fallback.code || 'queue/claimed')}). Your edited text is preserved — no changes were written to the running prompt.</div>
      <div class="row">
        <button type="button" class="btn small primary" data-queue-followup>Send edited text as follow-up</button>
        <button type="button" class="btn small" data-queue-duplicate>Create queued duplicate</button>
      </div>
    </div>` : '';
  return `<div class="queue-edit" role="group" aria-label="Edit queued prompt" data-queue-edit-form="${esc(edit.id)}">
    <div class="queue-edit-head"><strong>Edit queued prompt</strong><span class="muted small">revision ${esc(edit.revision)} · in-place, history kept</span></div>
    <label class="sr-only" for="queue-edit-title">Prompt title</label>
    <input id="queue-edit-title" class="input queue-edit-title" type="text" maxlength="240" value="${esc(edit.title || '')}" placeholder="Title" autocomplete="off" />
    <div class="queue-edit-toolbar" role="toolbar" aria-label="Markdown formatting">${toolbar}</div>
    <label class="sr-only" for="queue-edit-text">Prompt text (Markdown)</label>
    <textarea id="queue-edit-text" class="queue-edit-text" rows="8" spellcheck="true" aria-label="Prompt text in Markdown">${esc(edit.text || '')}</textarea>
    ${notice}${fallback}
    <div class="queue-edit-actions">
      <button type="button" class="btn small primary" data-queue-edit-save="${esc(edit.id)}"${edit.busy ? ' disabled' : ''}>${edit.busy ? 'Saving…' : 'Save'}</button>
      <button type="button" class="btn small" data-queue-edit-cancel>Cancel</button>
      <span class="muted small">Structural Markdown is kept. ⌘/Ctrl+Enter saves; Esc cancels.</span>
    </div>
  </div>`;
}
function applyQueueMarkdown(cmd) {
  const edit = state.queueEdit; if (!edit) return;
  const ta = $('#queue-edit-text');
  const current = ta && typeof ta.value === 'string' ? ta.value : (edit.text || '');
  let start = Number(ta?.selectionStart) || 0; let end = Number(ta?.selectionEnd) || 0;
  if (start > end) { const tmp = start; start = end; end = tmp; }
  start = Math.max(0, Math.min(current.length, start)); end = Math.max(start, Math.min(current.length, end));
  const sel = current.slice(start, end);
  let next = current;
  if (['bold', 'italic', 'code', 'codeblock'].includes(cmd)) {
    const marks = cmd === 'bold' ? ['**', '**'] : cmd === 'italic' ? ['_', '_'] : cmd === 'code' ? ['`', '`'] : ['```\n', '\n```'];
    const placeholder = cmd === 'bold' ? 'bold text' : cmd === 'italic' ? 'italic text' : 'code';
    const inner = sel || placeholder;
    next = current.slice(0, start) + marks[0] + inner + marks[1] + current.slice(end);
    if (ta && ta.setSelectionRange) ta.setSelectionRange(start + marks[0].length, start + marks[0].length + inner.length);
  } else {
    const blockStart = current.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const nl = current.indexOf('\n', end);
    const blockEnd = nl === -1 ? current.length : nl;
    const lines = current.slice(blockStart, blockEnd).split('\n');
    let changed;
    if (cmd === 'heading') changed = lines.map((l) => (l.startsWith('## ') ? l : `## ${l}`));
    else if (cmd === 'bullet') changed = lines.map((l) => (l.startsWith('- ') ? l : `- ${l}`));
    else if (cmd === 'number') changed = lines.map((l, i) => `${i + 1}. ${l.replace(/^\d+\.\s+/, '')}`);
    else if (cmd === 'quote') changed = lines.map((l) => (l.startsWith('> ') ? l : `> ${l}`));
    else return;
    next = current.slice(0, blockStart) + changed.join('\n') + current.slice(blockEnd);
  }
  edit.text = next;
  if (ta) { ta.value = next; if (ta.focus) ta.focus(); }
}
async function saveQueueEdit() {
  const edit = state.queueEdit; if (!edit || edit.busy) return;
  if (!String(edit.text || '').trim()) { edit.notice = { tone: 'error', text: 'Prompt text cannot be empty.' }; renderQueueUi(); return; }
  edit.busy = true; edit.notice = null; edit.fallback = null;
  renderQueueUi();
  try {
    const res = await patch(`/api/v1/prompts/${encodeURIComponent(edit.id)}/queue`, {
      projectId: state.projectId, expectedRevision: edit.revision, promptText: edit.text,
      title: String(edit.title || '').trim() || null, commandId: queueCommandId(),
    });
    if (state.queueEdit && state.queueEdit.id === edit.id) state.queueEdit = null;
    state.queueNotice = { tone: 'ok', text: `Saved in place${res?.version != null ? ` at revision ${res.version}` : ''}. Earlier text is kept in revision history.` };
    await reloadQueueAfterAction();
  } catch (error) {
    if (error?.code === 'auth/epoch-changed') return;
    if (state.queueEdit && state.queueEdit.id === edit.id) {
      edit.busy = false;
      const data = error?.data || {};
      if (error?.status === 409 && data.code === 'queue/revision-conflict') {
        const current = Number(data.currentRevision ?? data.details?.currentRevision);
        if (Number.isFinite(current) && current >= 1) edit.revision = current;
        edit.notice = { tone: 'warning', text: `This prompt changed since you opened it — it is now revision ${Number.isFinite(current) ? current : 'new'}. Your text is kept; review it, then Save again to update the latest revision. Nothing was overwritten.` };
      } else if (error?.status === 409 && ['queue/claimed', 'queue/invalid-state', 'queue/cancelled', 'queue/deleted'].includes(data.code)) {
        edit.fallback = { code: data.code, message: error.message };
        edit.notice = { tone: 'warning', text: 'This prompt can no longer be edited in place. Your edited text is preserved — no changes were written to the running prompt. Send it as a follow-up or create a queued duplicate.' };
      } else {
        edit.notice = { tone: 'error', text: apiErrorText(error) };
      }
      renderQueueUi();
      if (['queue/claimed', 'queue/deleted', 'queue/revision-conflict'].includes(data.code)) loadQueueTray({ silent: true }).catch(() => {});
      return;
    }
    toast(apiErrorText(error));
  }
}
async function submitQueueFallback(kind) {
  const edit = state.queueEdit; if (!edit) return;
  const text = String(edit.text || '').trim(); if (!text) { edit.notice = { tone: 'error', text: 'Prompt text cannot be empty.' }; renderQueueUi(); return; }
  if (edit.busy) return;
  edit.busy = true; renderQueueUi();
  try {
    const title = String(edit.title || '').trim() || text.split('\n')[0].slice(0, 120);
    const payload = {
      projectId: state.projectId, conversationId: edit.conversationId || state.conversationId || null,
      promptText: text, title, mode: edit.mode || 'ask', priority: edit.priority || 'medium',
      permissionMode: edit.permissionMode || 'auto', modelId: edit.modelId || null,
      queueOnly: kind === 'duplicate', commandId: queueCommandId(),
    };
    // No goalId here on purpose: a Goal is never carried over silently.
    const created = await post('/api/v1/prompts', payload);
    state.queueEdit = null;
    state.queueNotice = { tone: 'ok', text: kind === 'duplicate' ? 'Created a new queued duplicate of the edited text in this project.' : 'Sent the edited text as a new follow-up prompt — no running prompt was modified.' };
    if (created?.conversationId && !state.conversationId) rememberConversation(created.conversationId);
    await reloadQueueAfterAction();
    toast(kind === 'duplicate' ? 'Queued duplicate created.' : 'Follow-up sent with the edited text.');
  } catch (error) {
    if (state.queueEdit && state.queueEdit.id === edit.id) { edit.busy = false; edit.notice = { tone: 'error', text: apiErrorText(error) }; renderQueueUi(); }
    else toast(apiErrorText(error));
  }
}

// --- Queue delete + Undo ------------------------------------------------------
function openQueueDeleteModal(id) {
  const row = queueRowById(id); if (!row) { toast('This prompt is no longer in the active queue.'); return; }
  openModal(`<h2 id="v3-modal-title">Delete this queued prompt?</h2>
    <p><strong>${esc(queueTitle(row))}</strong> is removed from the queue. Its conversation, attachments, revision history and any Goal attachment are preserved.</p>
    <p class="muted small">Undo stays available for a short window after deleting (reported by the runtime). After that the queue entry stays deleted.</p>
    <div class="form-actions"><button class="btn" id="queue-delete-cancel">Cancel</button><button class="btn danger" id="queue-delete-confirm">Delete from queue</button></div>`);
  const cancel = $('#queue-delete-cancel'); if (cancel) cancel.onclick = closeModal;
  const confirmBtn = $('#queue-delete-confirm'); if (confirmBtn) confirmBtn.onclick = () => { deleteQueuePrompt(id).catch((e) => toast(e.message)); };
}
async function deleteQueuePrompt(id) {
  const row = queueRowById(id); if (!row) { closeModal(); return; }
  try {
    const res = await api(`/api/v1/prompts/${encodeURIComponent(id)}/queue`, {
      method: 'DELETE', body: JSON.stringify({ projectId: state.projectId, expectedRevision: Number(row.version ?? 1), commandId: queueCommandId() }),
    });
    closeModal();
    if (state.queueEdit && state.queueEdit.id === id) state.queueEdit = null;
    state.queueUndo = {
      id, undoToken: res?.undoToken ?? res?.tombstone?.id ?? null,
      expiresAt: res?.tombstone?.expiresAt ?? (res?.undoWindowMs ? new Date(Date.now() + Number(res.undoWindowMs)).toISOString() : null),
      title: queueTitle(row),
    };
    state.queueNotice = { tone: 'ok', text: 'Removed from the queue. Undo is available below.' };
    await reloadQueueAfterAction();
  } catch (error) {
    closeModal();
    if (error?.status === 409 || error?.status === 410) {
      state.queueNotice = { tone: 'error', text: apiErrorText(error) };
      await reloadQueueAfterAction();
    } else toast(apiErrorText(error));
  }
}
async function undoQueueDelete() {
  const undo = state.queueUndo; if (!undo) return;
  try {
    const res = await post(`/api/v1/prompts/${encodeURIComponent(undo.id)}/queue/restore`, { projectId: state.projectId, undoToken: undo.undoToken, commandId: queueCommandId() });
    state.queueUndo = null;
    state.queueNotice = { tone: 'ok', text: res?.held ? 'Restored to waiting — the runtime reports a Goal or policy blocker.' : `Restored to ${res?.status || 'queued'}${res?.queuePosition != null ? ` at position ${res.queuePosition}` : ''}.` };
    await reloadQueueAfterAction();
  } catch (error) {
    const code = error?.data?.code;
    if (error?.status === 410 || code === 'queue/undo-expired') {
      state.queueUndo = null;
      state.queueNotice = { tone: 'error', text: 'The Undo window has expired — the prompt stays deleted.' };
      renderQueueUi();
      return;
    }
    state.queueNotice = { tone: 'error', text: apiErrorText(error) };
    renderQueueUi();
  }
}

// --- Send now: precise reasons + busy-lane options ---------------------------
function openQueueReasonsModal(title, message, reasons, { footer = '' } = {}) {
  openModal(`<h2 id="v3-modal-title">${esc(title)}</h2>${message ? `<p>${esc(message)}</p>` : ''}${queueReasonsHtml(reasons)}${footer}
    <div class="form-actions"><button class="btn" id="queue-reasons-close">Close</button></div>`);
  const close = $('#queue-reasons-close'); if (close) close.onclick = closeModal;
}
function openQueueSendNowBusyModal(id, data, lastMode = 'block') {
  const row = queueRowById(id); const title = row ? queueTitle(row) : id;
  const reasons = data?.reasons || [];
  const lane = data?.lane || {};
  const offered = Array.isArray(data?.options) ? data.options : ['next', 'parallel', 'replace'];
  const options = [];
  if (offered.includes('next')) options.push(`<button type="button" class="btn queue-send-option" data-queue-send-strategy="next"><strong>Run next</strong><span>When the lane frees, claim this prompt before other queued work.</span></button>`);
  if (offered.includes('parallel')) options.push(`<button type="button" class="btn queue-send-option" data-queue-send-strategy="parallel"><strong>Parallel fork</strong><span>Start an independent copy in a new context now, leaving the current run alone. Requires a free global slot.</span></button>`);
  if (offered.includes('replace')) options.push(`<button type="button" class="btn queue-send-option danger" data-queue-send-strategy="replace"><strong>Stop current &amp; send now</strong><span>Cancel the oldest running prompt in this project, then claim this prompt. Confirmation required.</span></button>`);
  openModal(`<h2 id="v3-modal-title">The lane is busy</h2>
    <p>Send <strong>${esc(title)}</strong> now — choose how to handle the running work${lastMode !== 'block' ? ` (the “${esc(lastMode)}” option was refused)` : ''}.</p>
    ${queueReasonsHtml(reasons)}
    ${lane.projectRunningIds?.length ? `<p class="muted small">Running in this project: ${esc(lane.projectRunningIds.join(', '))} · global active ${esc(lane.globalActive ?? '—')} · project concurrency ${esc(lane.perProjectConcurrency ?? '—')} · global concurrency ${esc(lane.effectiveConcurrency ?? '—')}</p>` : ''}
    <div class="queue-send-options" role="group" aria-label="Busy lane options">${options.join('')}</div>
    <div class="form-actions"><button class="btn" id="queue-send-busy-cancel">Cancel</button></div>`);
  const cancel = $('#queue-send-busy-cancel'); if (cancel) cancel.onclick = closeModal;
  const box = $('#v3-modal-box');
  const buttons = box && box.querySelectorAll ? [...box.querySelectorAll('[data-queue-send-strategy]')] : [];
  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      const strategy = btn.dataset.queueSendStrategy;
      closeModal();
      if (strategy === 'replace') openQueueReplaceConfirmModal(id);
      else queueSendNow(id, strategy).catch(() => {});
    });
  }
  state.queueBusyModal = { id, data };
}
function openQueueReplaceConfirmModal(id) {
  const row = queueRowById(id); const title = row ? queueTitle(row) : id;
  const running = (state.queueItems || []).filter((r) => r.status === 'running').map((r) => queueTitle(r));
  openModal(`<h2 id="v3-modal-title">Stop the running prompt and send this one?</h2>
    <p><strong>${esc(running[0] || 'The oldest running prompt in this project')}</strong> will be cancelled first. Its conversation history and output are kept.</p>
    <p class="muted small">The selected prompt <strong>${esc(title)}</strong> is sent only after the cancellation is acknowledged. If the lane does not free in time, nothing is sent.</p>
    <div class="form-actions"><button class="btn" id="queue-replace-cancel">Cancel</button><button class="btn danger" id="queue-replace-confirm">Stop current &amp; send now</button></div>`);
  const cancel = $('#queue-replace-cancel'); if (cancel) cancel.onclick = closeModal;
  const confirmBtn = $('#queue-replace-confirm'); if (confirmBtn) confirmBtn.onclick = () => { closeModal(); queueSendNow(id, 'replace').catch(() => {}); };
}
function sendNowSuccessText(res) {
  if (res?.action === 'parallel_fork') return `Started an independent parallel fork${res.fork?.id ? ` (${res.fork.id})` : ''}; the original prompt stays queued.`;
  if (res?.action === 'run_next_pending') return 'Accepted — this prompt runs next when the lane frees.';
  if (res?.action === 'replaced_and_claimed') return `Stopped the running prompt${res.replacedPromptId ? ` (${res.replacedPromptId})` : ''} and sent this prompt now.`;
  return 'Sent now — the authoritative scheduler claimed this prompt.';
}
async function queueSendNow(id, onBusy = 'block') {
  const row = queueRowById(id); if (!row) { toast('This prompt is no longer in the active queue.'); return; }
  if (row.status === 'running') { toast('This prompt is already running.'); return; }
  try {
    const res = await post(`/api/v1/prompts/${encodeURIComponent(id)}/send-now`, {
      projectId: state.projectId, onBusy, expectedRevision: Number(row.version ?? 1), commandId: queueCommandId(),
    });
    closeModal();
    state.queueEdit = null;
    state.queueNotice = { tone: 'ok', text: sendNowSuccessText(res) };
    toast(sendNowSuccessText(res));
    await reloadQueueAfterAction();
  } catch (error) {
    if (error?.code === 'auth/epoch-changed') return;
    const data = error?.data || {}; const code = data.code;
    if (code === 'queue/lane-busy') { openQueueSendNowBusyModal(id, data, onBusy); return; }
    if (code === 'queue/blocked') {
      openQueueReasonsModal('This prompt is blocked from dispatch', 'The runtime refused to claim it. No running prompt was changed.', data.reasons || []);
      await reloadQueueAfterAction();
      return;
    }
    if (code === 'queue/claimed' || code === 'queue/deleted' || code === 'queue/invalid-state' || code === 'queue/revision-conflict') {
      state.queueNotice = { tone: 'error', text: apiErrorText(error) };
      await reloadQueueAfterAction();
      return;
    }
    state.queueNotice = { tone: 'error', text: apiErrorText(error) };
    if (code === 'queue/scheduler-not-running' || code === 'queue/cancel-not-acknowledged' || code === 'queue/manual-approval-single-use' || code === 'queue/claim-not-acquired') {
      openQueueReasonsModal('Send now was refused', error.message || 'The runtime did not send this prompt.', data.reasons || []);
    }
    renderQueueUi();
  }
}

// --- Goal pickers, detail, progress/proof, edit, create, lifecycle ----------
async function openGoalPickerModal(context = { mode: 'next' }) {
  await loadGoals({ silent: true });
  const mode = context.mode || 'next';
  const ctx = { mode, promptRunId: context.promptRunId || null, conversationId: context.conversationId || state.conversationId || null };
  state.goalPickerContext = ctx;
  const heading = mode === 'conversation' ? 'Goal for this conversation' : mode === 'prompt' ? 'Goal for this prompt' : 'Goal for the next prompt';
  const explain = mode === 'conversation'
    ? 'Attaching a Goal to this conversation governs its prompts. Pausing the Goal freezes new dispatch.'
    : mode === 'prompt' ? 'This Goal is attached to this prompt only.'
      : 'The choice applies to this next prompt only and is never carried over automatically.';
  const actionLabel = mode === 'conversation' ? 'Attach to this conversation' : mode === 'prompt' ? 'Attach to this prompt' : 'Use for next prompt';
  const isChosen = (g) => (mode === 'next' && state.goalSelectionId === g.id)
    || (mode === 'conversation' && ctx.conversationId && (g.attachments || []).some((a) => a && a.conversationId === ctx.conversationId && !a.detachedAt))
    || (mode === 'prompt' && ctx.promptRunId && (g.attachments || []).some((a) => a && a.promptRunId === ctx.promptRunId && !a.detachedAt));
  const rows = (state.goals || []).length ? state.goals.map((g) => {
    const chosen = isChosen(g);
    const attr = mode === 'conversation' ? `data-goal-attach-conversation="${esc(g.id)}"` : mode === 'prompt' ? `data-goal-attach-prompt="${esc(g.id)}" data-prompt-id="${esc(ctx.promptRunId || '')}"` : `data-goal-use="${esc(g.id)}"`;
    return `<div class="goal-pick-row">
      <div class="goal-pick-head">${goalBadgeHtml(g)}<strong class="goal-pick-title">${esc(g.title)}</strong><span class="muted small">${esc(goalPercentText(g.progress))}</span></div>
      <div class="muted small goal-pick-objective">${esc(String(g.objective || '').slice(0, 200))}</div>
      <div class="row goal-pick-actions">
        <button type="button" class="btn small ${chosen ? 'primary' : ''}" ${attr}>${chosen ? 'Selected — ' : ''}${actionLabel}</button>
        <button type="button" class="btn small ghost" data-goal-open="${esc(g.id)}">Details</button>
      </div>
    </div>`;
  }).join('') : '<p class="muted">No goals in this project yet. Create one to give work explicit, verified acceptance criteria.</p>';
  openModal(`<h2 id="v3-modal-title">${esc(heading)}</h2>
    <p>${esc(explain)}</p>
    <div class="goal-picker">${rows}</div>
    <div class="form-actions" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
      <button type="button" class="btn" data-goal-new>＋ New goal</button>
      <span class="row">
        ${mode === 'next' ? '<button type="button" class="btn" data-goal-use="">No goal</button>' : ''}
        <button type="button" class="btn ghost" data-goal-picker-close>Close</button>
      </span>
    </div>`);
}
function chooseGoalForNextPrompt(id) {
  const goal = id ? (state.goals || []).find((g) => g.id === id) : null;
  state.goalSelectionId = goal ? goal.id : null;
  closeModal();
  renderQueueUi();
  toast(goal ? `Goal selected for the next prompt only: ${goal.title}` : 'The next prompt will not be attached to a Goal.');
}
async function attachGoalToConversation(goalId, { silent = false, keepModal = false } = {}) {
  if (!state.conversationId) { if (!silent) toast('Open a conversation before attaching a conversation Goal.'); return false; }
  try {
    const res = await post(`/api/v1/goals/${encodeURIComponent(goalId)}/attach`, { conversationId: state.conversationId });
    if (!keepModal) closeModal();
    await loadGoals({ silent: true }); await loadQueueTray({ silent: true });
    if (state.view === 'chat') await loadChat({ silent: true });
    renderQueueUi();
    if (!silent) toast(res?.duplicate ? 'Goal was already attached to this conversation.' : 'Goal attached to this conversation.');
    return true;
  } catch (error) {
    state.queueNotice = { tone: 'error', text: apiErrorText(error) };
    if (!silent) toast(apiErrorText(error)); else renderQueueUi();
    return false;
  }
}
async function attachGoalToPrompt(goalId, promptRunId, { silent = false, keepModal = false } = {}) {
  if (!promptRunId) { if (!silent) toast('No prompt selected.'); return false; }
  try {
    const res = await post(`/api/v1/goals/${encodeURIComponent(goalId)}/attach`, { promptRunId });
    if (!keepModal) closeModal();
    await loadGoals({ silent: true }); await loadQueueTray({ silent: true });
    if (state.view === 'chat') await loadChat({ silent: true });
    renderQueueUi();
    if (!silent) toast(res?.duplicate ? 'Goal was already attached to this prompt.' : 'Goal attached to this prompt.');
    return true;
  } catch (error) {
    state.queueNotice = { tone: 'error', text: apiErrorText(error) };
    if (!silent) toast(apiErrorText(error)); else renderQueueUi();
    return false;
  }
}
async function detachGoal(goalId, { promptRunId = null, conversationId = null } = {}) {
  const body = { reason: 'detached by owner from the composer or prompt' };
  if (promptRunId) body.promptRunId = promptRunId; else if (conversationId) body.conversationId = conversationId;
  else { toast('No attachment target to detach.'); return; }
  try {
    const res = await post(`/api/v1/goals/${encodeURIComponent(goalId)}/detach`, body);
    closeModal();
    state.queueNotice = { tone: 'ok', text: `Goal detached${res?.releasedPromptCount ? ` — ${res.releasedPromptCount} held prompt(s) revalidated` : ''}.` };
    await loadGoals({ silent: true }); await loadQueueTray({ silent: true });
    if (state.view === 'chat') await loadChat({ silent: true });
    renderQueueUi();
  } catch (error) {
    closeModal();
    state.queueNotice = { tone: 'error', text: apiErrorText(error) };
    renderQueueUi();
  }
}
async function goalAction(id, action) {
  try {
    let res = null;
    if (action === 'pause') res = await post(`/api/v1/goals/${encodeURIComponent(id)}/pause`, { reason: 'owner paused from the goal affordance' });
    else if (action === 'resume') res = await post(`/api/v1/goals/${encodeURIComponent(id)}/resume`, {});
    else if (action === 'activate') res = await post(`/api/v1/goals/${encodeURIComponent(id)}/activate`, {});
    else return false;
    closeModal();
    const held = Number(res?.heldPromptCount) || 0; const released = Number(res?.releasedPromptCount) || 0;
    state.queueNotice = {
      tone: 'ok',
      text: action === 'pause' ? `Goal paused — new dispatch frozen${held ? `; ${held} queued prompt(s) moved to waiting` : ''}.`
        : action === 'resume' ? `Goal resumed${released ? ` — ${released} held prompt(s) released` : ''}.`
          : `Goal activated${released ? ` — ${released} prompt(s) released` : ''}.`,
    };
    await loadGoals({ silent: true }); await loadQueueTray({ silent: true });
    if (state.view === 'chat') await loadChat({ silent: true });
    renderQueueUi();
    return true;
  } catch (error) {
    state.queueNotice = { tone: 'error', text: `Goal ${action} refused: ${apiErrorText(error)}` };
    renderQueueUi();
    if (Array.isArray(error?.data?.details?.blockers) && error.data.details.blockers.length) {
      openModal(`<h2 id="v3-modal-title">Goal ${esc(action)} blocked</h2><p>${esc(error.message || 'The runtime refused this transition.')}</p>${queueReasonsHtml(error.data.details.blockers)}<div class="form-actions"><button class="btn" id="goal-blocked-close">Close</button></div>`);
      const close = $('#goal-blocked-close'); if (close) close.onclick = closeModal;
    }
    return false;
  }
}
function goalCriterionListHtml(criteria) {
  const list = Array.isArray(criteria) ? criteria : [];
  if (!list.length) return '<div class="muted small">No acceptance criteria yet — progress is “Assessing scope” (no fake %).</div>';
  return `<ul class="goal-criteria">${list.map((c) => {
    const status = c.status || 'unverified';
    const cls = status === 'verified' ? 'done' : status === 'rejected' ? 'blocked' : 'pending';
    const label = status === 'verified' ? 'Verified' : status === 'rejected' ? 'Rejected' : 'Unverified';
    return `<li class="goal-criterion"><span class="status st-${cls}">${label}</span><span class="goal-criterion-text">${esc(c.text || '')}</span><span class="muted small">weight ${esc(c.weight ?? 1)}</span>${c.note ? `<span class="muted small">${esc(c.note)}</span>` : ''}</li>`;
  }).join('')}</ul>`;
}
function goalProofSectionHtml(proof) {
  if (!proof) return '<div class="muted small">Proof trail is not available from this runtime.</div>';
  const evidence = proof.evidence || []; const verifications = proof.verifications || [];
  return `<div class="goal-proof">
    <div class="muted small">Evidence ${evidence.length} · Verifications ${verifications.length} · Checkpoint events ${(proof.checkpointEvents || []).length} · Approvals ${(proof.approvals || []).length} · Accepted results ${(proof.acceptedResults || []).length}</div>
    ${evidence.length ? `<h4>Evidence</h4><ul class="goal-proof-list">${evidence.map((e) => `<li><strong>${esc(e.title || 'Evidence')}</strong> <span class="badge neutral">${esc(e.kind || 'evidence')}</span>${e.criterionId ? ` <code>${esc(e.criterionId)}</code>` : ''}${e.summary ? ` — ${esc(e.summary)}` : ''}</li>`).join('')}</ul>` : '<div class="muted small">No evidence recorded yet.</div>'}
    ${verifications.length ? `<h4>Verifications</h4><ul class="goal-proof-list">${verifications.map((v) => `<li><span class="badge ${v.verdict === 'verified' ? 'green' : 'red'}">${esc(v.verdict || 'verdict')}</span> <code>${esc(v.criterionId || '')}</code>${v.note ? ` — ${esc(v.note)}` : ''}</li>`).join('')}</ul>` : ''}
  </div>`;
}
function renderGoalDetailModal(g, p) {
  const progress = p?.progress || g.progress || {};
  const criteria = p?.acceptanceCriteria || g.acceptanceCriteria || [];
  const checkpoints = p?.checkpoints || g.checkpoints || [];
  const reasons = g.dispatch?.reasons || [];
  const attachments = g.attachments || [];
  const attSummary = attachments.map((a) => a.promptRunId ? `prompt ${a.promptRunId}` : a.conversationId ? `conversation ${a.conversationId}` : a.id).join(', ') || 'None';
  const attachedConv = Boolean(state.conversationId) && attachments.some((a) => a.conversationId === state.conversationId && !a.detachedAt);
  const actions = [];
  if (g.state === 'draft') actions.push(`<button type="button" class="btn primary" data-goal-activate="${esc(g.id)}">Activate goal</button>`);
  if (['active', 'waiting', 'blocked', 'needs_action', 'verifying', 'pausing'].includes(g.state)) actions.push(`<button type="button" class="btn" data-goal-pause="${esc(g.id)}">Pause goal</button>`);
  if (g.state === 'paused') actions.push(`<button type="button" class="btn primary" data-goal-resume="${esc(g.id)}">Resume goal</button>`);
  actions.push(`<button type="button" class="btn" data-goal-edit="${esc(g.id)}">Edit goal</button>`);
  actions.push(`<button type="button" class="btn" data-goal-progress="${esc(g.id)}">View progress &amp; proof</button>`);
  if (state.conversationId && !attachedConv) actions.push(`<button type="button" class="btn ghost" data-goal-attach-conversation="${esc(g.id)}">Attach to this conversation</button>`);
  if (attachedConv) actions.push(`<button type="button" class="btn ghost" data-goal-detach-conversation="${esc(g.id)}">Detach from this conversation</button>`);
  actions.push(`<button type="button" class="btn ghost" data-goal-use="${esc(g.id)}">Use for next prompt</button>`);
  actions.push(`<button type="button" class="btn danger" data-goal-delete="${esc(g.id)}">Delete goal</button>`);
  openModal(`<h2 id="v3-modal-title">${esc(g.title)}</h2>
    <div class="row goal-detail-row">${goalBadgeHtml(g)}<span class="muted small">revision ${esc(g.revision?.number ?? '—')} · priority ${esc(g.priority || 'normal')}</span>${g.deadlineAt ? `<span class="muted small">due ${esc(fmtTime(g.deadlineAt))}</span>` : ''}</div>
    ${goalProgressHtml(progress)}
    <div class="goal-detail-section"><h3>Objective</h3><p dir="auto">${esc(g.objective || '')}</p></div>
    <div class="goal-detail-section"><h3>Acceptance criteria</h3>${goalCriterionListHtml(criteria)}</div>
    ${checkpoints.length ? `<div class="goal-detail-section"><h3>Checkpoints</h3><ul class="goal-criteria">${checkpoints.map((c) => `<li class="goal-criterion"><span class="status st-${c.met ? 'done' : 'pending'}">${c.met ? 'Met' : 'Not met'}</span><span>${esc(c.title || '')}</span>${c.required ? '<span class="muted small">required</span>' : ''}</li>`).join('')}</ul></div>` : ''}
    <div class="goal-detail-section"><h3>Dispatch</h3>${queueReasonsHtml(reasons, { empty: g.dispatch?.allowed === false ? '' : 'Dispatch allowed.' })}<div class="muted small">Rounds ${esc(g.roundGuard?.roundsUsed ?? 0)} / ${esc(g.roundGuard?.maxRounds ?? '—')}${g.roundGuard?.exhausted ? ' · round limit reached' : ''}</div></div>
    <div class="muted small">Attachments: ${esc(attSummary)}</div>
    <div class="row goal-detail-actions">${actions.join('')}</div>
    <div class="form-actions"><button type="button" class="btn ghost" id="goal-detail-close">Close</button></div>`);
  const close = $('#goal-detail-close'); if (close) close.onclick = closeModal;
}
async function openGoalDetailModal(id) {
  try {
    const [goalRes, progressRes] = await Promise.all([
      api(`/api/v1/goals/${encodeURIComponent(id)}`),
      api(`/api/v1/goals/${encodeURIComponent(id)}/progress`).catch(() => null),
    ]);
    const g = goalRes?.goal || goalRes;
    if (!g || !g.id) { toast('Goal not found.'); return; }
    renderGoalDetailModal(g, progressRes);
  } catch (error) { toast(apiErrorText(error)); }
}
async function openGoalProgressModal(id) {
  try {
    const g = (state.goals || []).find((x) => x.id === id) || { id, title: 'Goal' };
    const p = await api(`/api/v1/goals/${encodeURIComponent(id)}/progress`);
    const proof = p?.proof || null;
    const backups = proof?.checkpoints || p?.checkpoints || [];
    openModal(`<h2 id="v3-modal-title">Progress &amp; proof — ${esc(g.title)}</h2>
      <div class="row goal-detail-row">${goalBadgeHtml(p?.state || g.state || 'unknown')}<span class="muted small">revision ${esc(p?.revision?.number ?? '—')}</span></div>
      ${goalProgressHtml(p?.progress || g.progress, { label: 'Goal verified progress (proof view)' })}
      <div class="goal-detail-section"><h3>Acceptance criteria</h3>${goalCriterionListHtml(p?.acceptanceCriteria || g.acceptanceCriteria || [])}</div>
      <div class="goal-detail-section"><h3>Checkpoints</h3>${backups.length ? `<ul class="goal-criteria">${backups.map((c) => `<li class="goal-criterion"><span class="status st-${c.met ? 'done' : 'pending'}">${c.met ? 'Met' : 'Not met'}</span><span>${esc(c.title || '')}</span></li>`).join('')}</ul>` : '<div class="muted small">No checkpoints defined.</div>'}</div>
      <div class="goal-detail-section"><h3>Dispatch &amp; rounds</h3>${queueReasonsHtml((p?.dispatch || g.dispatch)?.reasons || [], { empty: (p?.dispatch || g.dispatch)?.allowed === false ? '' : 'Dispatch allowed.' })}<div class="muted small">Rounds ${esc(p?.roundGuard?.roundsUsed ?? g.roundGuard?.roundsUsed ?? 0)} / ${esc(p?.roundGuard?.maxRounds ?? g.roundGuard?.maxRounds ?? '—')} · state ${esc(p?.state || g.state || 'unknown')}${p?.isDone ? ' · Done' : ' · Not done'}</div></div>
      <div class="goal-detail-section"><h3>Proof trail</h3>${goalProofSectionHtml(proof)}</div>
      <div class="form-actions"><button type="button" class="btn ghost" id="goal-progress-close">Close</button></div>`, { wide: true });
    const close = $('#goal-progress-close'); if (close) close.onclick = closeModal;
  } catch (error) { toast(apiErrorText(error)); }
}
async function openGoalEditModal(id) {
  let g = (state.goals || []).find((x) => x.id === id);
  try { if (!g) g = (await api(`/api/v1/goals/${encodeURIComponent(id)}`)).goal; } catch (error) { toast(apiErrorText(error)); return; }
  if (!g) return;
  const criteriaLines = (g.acceptanceCriteria || []).map((c) => c.text || '').join('\n');
  let deadlineValue = '';
  if (g.deadlineAt) {
    const d = new Date(g.deadlineAt);
    if (!Number.isNaN(d.getTime())) {
      const pad = (n) => String(n).padStart(2, '0');
      deadlineValue = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
  }
  openModal(`<h2 id="v3-modal-title">Edit goal</h2>
    <p>Editing creates a new immutable revision (currently ${esc(g.revision?.number ?? 1)}). Changing a criterion invalidates its earlier verification, and revisions reset approvals.</p>
    <div class="form-row"><label for="goal-edit-title">Title</label><input id="goal-edit-title" class="input" maxlength="200" value="${esc(g.title || '')}" /></div>
    <div class="form-row"><label for="goal-edit-objective">Objective</label><textarea id="goal-edit-objective" class="input" rows="4">${esc(g.objective || '')}</textarea></div>
    <div class="form-row"><label for="goal-edit-criteria">Acceptance criteria (one per line)</label><textarea id="goal-edit-criteria" class="input" rows="5">${esc(criteriaLines)}</textarea></div>
    <div class="row">
      <div class="form-row" style="flex:1;"><label for="goal-edit-priority">Priority</label><select id="goal-edit-priority" class="select">${['low', 'normal', 'high', 'critical'].map((p) => `<option value="${p}"${g.priority === p ? ' selected' : ''}>${p}</option>`).join('')}</select></div>
      <div class="form-row" style="flex:1;"><label for="goal-edit-rounds">Max rounds</label><input id="goal-edit-rounds" class="input" type="number" min="1" max="500" value="${esc(g.roundGuard?.maxRounds ?? 25)}" /></div>
    </div>
    <div class="form-row"><label for="goal-edit-deadline">Deadline (optional)</label><input id="goal-edit-deadline" class="input" type="datetime-local" value="${esc(deadlineValue)}" /></div>
    <div class="form-actions"><button type="button" class="btn" id="goal-edit-cancel">Cancel</button><button type="button" class="btn primary" id="goal-edit-save">Save new revision</button></div>`);
  const cancel = $('#goal-edit-cancel'); if (cancel) cancel.onclick = closeModal;
  const save = $('#goal-edit-save'); if (save) save.onclick = () => { saveGoalEdit(g).catch((e) => toast(e.message)); };
}
async function saveGoalEdit(g) {
  const val = (sel) => $(sel)?.value ?? '';
  const title = String(val('#goal-edit-title')).trim(); const objective = String(val('#goal-edit-objective')).trim();
  if (!title || !objective) { toast('Goal title and objective are required.'); return; }
  const criteriaText = String(val('#goal-edit-criteria')).split('\n').map((s) => s.trim()).filter(Boolean);
  const existing = g.acceptanceCriteria || [];
  const acceptanceCriteria = criteriaText.map((text, i) => {
    const prev = existing[i];
    const criterion = { text, weight: prev && typeof prev.weight === 'number' ? prev.weight : 1 };
    if (prev?.id) criterion.id = prev.id;
    if (prev?.verification) criterion.verification = prev.verification;
    return criterion;
  });
  const changes = {};
  if (title !== g.title) changes.title = title;
  if (objective !== g.objective) changes.objective = objective;
  if (JSON.stringify(criteriaText) !== JSON.stringify(existing.map((c) => c.text || ''))) changes.acceptanceCriteria = acceptanceCriteria;
  const priority = String(val('#goal-edit-priority'));
  if (priority && priority !== g.priority) changes.priority = priority;
  const rounds = Number(val('#goal-edit-rounds'));
  if (Number.isFinite(rounds) && rounds >= 1 && rounds !== g.roundGuard?.maxRounds) changes.maxRounds = Math.min(500, Math.round(rounds));
  const deadlineRaw = String(val('#goal-edit-deadline'));
  if (deadlineRaw) {
    const d = new Date(deadlineRaw); if (Number.isNaN(d.getTime())) { toast('Invalid deadline.'); return; }
    const iso = d.toISOString(); if (iso !== g.deadlineAt) changes.deadlineAt = iso;
  } else if (g.deadlineAt) changes.deadlineAt = null;
  if (!Object.keys(changes).length) { closeModal(); toast('No goal changes to save.'); return; }
  const btn = $('#goal-edit-save'); if (btn) btn.disabled = true;
  try {
    const res = await post(`/api/v1/goals/${encodeURIComponent(g.id)}/revise`, { expectedRevision: Number(g.revision?.number ?? 1), changes, summary: 'Edited from the composer goal affordance' });
    closeModal();
    state.queueNotice = { tone: 'ok', text: `Goal revised to revision ${res?.goal?.revision?.number ?? 'next'}.` };
    await loadGoals({ silent: true }); await loadQueueTray({ silent: true });
    renderQueueUi();
    toast(`Goal revised to revision ${res?.goal?.revision?.number ?? 'next'}.`);
    if (res?.goal?.id) await openGoalDetailModal(res.goal.id);
  } catch (error) {
    if (btn) btn.disabled = false;
    if (error?.data?.code === 'goals/conflict') toast('Goal changed since you opened it. Reopen the editor to see the latest revision before saving.');
    else toast(apiErrorText(error));
  }
}
function openGoalCreateModal() {
  if (!state.projectId) { toast('Choose an explicit project before creating a Goal.'); return; }
  openModal(`<h2 id="v3-modal-title">New goal</h2>
    <p>A Goal is created in Draft. Prompts attached to a draft or paused Goal wait (held) until you activate or resume it.</p>
    <div class="form-row"><label for="goal-new-title">Title</label><input id="goal-new-title" class="input" maxlength="200" placeholder="Ship the verified outcome" autocomplete="off" /></div>
    <div class="form-row"><label for="goal-new-objective">Objective</label><textarea id="goal-new-objective" class="input" rows="4" placeholder="What outcome should this Goal achieve?"></textarea></div>
    <div class="form-row"><label for="goal-new-criteria">Acceptance criteria (one per line — verified progress)</label><textarea id="goal-new-criteria" class="input" rows="4" placeholder="One measurable criterion per line"></textarea></div>
    <div class="row">
      <div class="form-row" style="flex:1;"><label for="goal-new-priority">Priority</label><select id="goal-new-priority" class="select"><option value="normal">normal</option><option value="high">high</option><option value="low">low</option><option value="critical">critical</option></select></div>
      <div class="form-row" style="flex:1;"><label for="goal-new-rounds">Max rounds</label><input id="goal-new-rounds" class="input" type="number" min="1" max="500" value="25" /></div>
    </div>
    <div class="form-row"><label for="goal-new-deadline">Deadline (optional)</label><input id="goal-new-deadline" class="input" type="datetime-local" /></div>
    <div class="form-actions"><button type="button" class="btn" id="goal-new-cancel">Cancel</button><button type="button" class="btn primary" id="goal-new-create">Create draft goal</button></div>`);
  const cancel = $('#goal-new-cancel'); if (cancel) cancel.onclick = closeModal;
  const save = $('#goal-new-create'); if (save) save.onclick = () => { createGoalFromModal().catch((e) => toast(e.message)); };
}
async function createGoalFromModal() {
  const val = (sel) => $(sel)?.value ?? '';
  const title = String(val('#goal-new-title')).trim(); const objective = String(val('#goal-new-objective')).trim();
  if (!title || !objective) { toast('Goal title and objective are required.'); return; }
  const lines = String(val('#goal-new-criteria')).split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 100);
  const bodyPayload = { projectId: state.projectId, title, objective, acceptanceCriteria: lines.map((text) => ({ text })), priority: String(val('#goal-new-priority')) || 'normal' };
  const rounds = Number(val('#goal-new-rounds'));
  if (Number.isFinite(rounds) && rounds >= 1) bodyPayload.maxRounds = Math.min(500, Math.max(1, Math.round(rounds)));
  const deadlineRaw = String(val('#goal-new-deadline'));
  if (deadlineRaw) { const d = new Date(deadlineRaw); if (!Number.isNaN(d.getTime())) bodyPayload.deadlineAt = d.toISOString(); }
  const btn = $('#goal-new-create'); if (btn) btn.disabled = true;
  try {
    const res = await post('/api/v1/goals', bodyPayload);
    const goal = res?.goal || res; const id = goal?.id;
    closeModal();
    await loadGoals({ silent: true });
    const context = state.goalCreateContext || { mode: 'next' };
    state.goalCreateContext = null;
    if (id) {
      if (context.mode === 'conversation') await attachGoalToConversation(id, { silent: true, keepModal: true });
      else if (context.mode === 'prompt' && context.promptRunId) await attachGoalToPrompt(id, context.promptRunId, { silent: true, keepModal: true });
      else state.goalSelectionId = id;
    }
    renderQueueUi();
    toast('Goal draft created. Activate it before its attached prompts can dispatch.');
    if (id) await openGoalDetailModal(id);
  } catch (error) { if (btn) btn.disabled = false; toast(apiErrorText(error)); }
}
function openGoalDeleteModal(id) {
  const g = (state.goals || []).find((x) => x.id === id); if (!g) return;
  openModal(`<h2 id="v3-modal-title">Delete this Goal?</h2>
    <p><strong>${esc(g.title)}</strong> will be soft-deleted. Its revisions, evidence, verifications and proof are preserved; active prompt/conversation attachments are closed. Attached queued prompts are not auto-restarted.</p>
    <div class="form-actions"><button type="button" class="btn" id="goal-delete-cancel">Cancel</button><button type="button" class="btn danger" id="goal-delete-confirm">Delete goal</button></div>`);
  const cancel = $('#goal-delete-cancel'); if (cancel) cancel.onclick = closeModal;
  const confirmBtn = $('#goal-delete-confirm'); if (confirmBtn) confirmBtn.onclick = () => { deleteGoal(id).catch((e) => toast(e.message)); };
}
async function deleteGoal(id) {
  try {
    await api(`/api/v1/goals/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ reason: 'deleted by owner from the goal affordance' }) });
    closeModal();
    if (state.goalSelectionId === id) state.goalSelectionId = null;
    state.queueNotice = { tone: 'ok', text: 'Goal deleted — history, revisions and evidence are preserved.' };
    await loadGoals({ silent: true }); await loadQueueTray({ silent: true });
    if (state.view === 'chat') await loadChat({ silent: true });
    renderQueueUi();
    toast('Goal deleted (history preserved).');
  } catch (error) {
    closeModal();
    state.queueNotice = { tone: 'error', text: apiErrorText(error) };
    renderQueueUi();
    toast(apiErrorText(error));
  }
}

// ---------------------------------------------------------------------------
// Backlog
// ---------------------------------------------------------------------------
async function loadBacklog() {
  state.backlogSelected.clear();
  const [bs, items] = await Promise.all([
    api('/api/v1/backlogs?includeArchived=1'),
    api('/api/v1/backlog/items' + projectQuery({ limit: 1000 })),
  ]);
  state.backlogs = bs.backlogs || []; state.backlogItems = items.items || [];
  if (state.backlogId !== 'all' && !state.backlogs.some((b) => b.id === state.backlogId)) state.backlogId = 'all';
  renderBacklog();
  if (sidebarModelAvailable()) renderSidebarModel();
}
function filteredBacklogItems() {
  let items = state.backlogItems;
  if (state.backlogId !== 'all') items = items.filter((i) => i.backlogId === state.backlogId);
  if (state.backlogCategory !== 'all') items = items.filter((i) => (i.ownerCategory || categoryOf(i.status)) === state.backlogCategory);
  if (state.backlogQuery.trim()) { const q = state.backlogQuery.trim().toLowerCase(); items = items.filter((i) => `${i.title} ${i.promptText} ${i.backlogName || ''}`.toLowerCase().includes(q)); }
  return items;
}
function backlogItemHtml(i) {
  const cat = i.ownerCategory || categoryOf(i.status);
  const backlogOptions = state.backlogs.filter((b) => !b.archivedAt).map((b) => `<option value="${esc(b.id)}" ${b.id === i.backlogId ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
  return `<article class="backlog-item" draggable="true" data-backlog-item="${esc(i.id)}">
    <input class="backlog-check" type="checkbox" data-select-prompt="${esc(i.id)}" aria-label="Select ${esc(i.title)}" ${state.backlogSelected.has(i.id) ? 'checked' : ''} />
    <div class="backlog-main">
      <div class="backlog-top">${statusBadge(cat, i.status)}<div class="backlog-title">${esc(i.title)}</div>
        <button class="btn small ghost" data-open-conversation="${esc(i.conversationId || '')}" ${i.conversationId ? '' : 'disabled'}>Open chat</button></div>
      <div class="backlog-preview">${esc(i.promptText)}</div>
      <div class="backlog-meta">
        <label>Backlog <select class="plain-select" data-move-prompt="${esc(i.id)}" aria-label="Move to backlog">${backlogOptions}</select></label>
        <label>Priority <select class="plain-select" data-priority-prompt="${esc(i.id)}" aria-label="Priority">${['low','medium','high','critical'].map((p) => `<option value="${p}" ${i.priority === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
        <span>${esc(i.mode || 'ask')}</span><span>${esc(fmtTime(i.createdAt))}</span>
        ${i.scheduledFor ? `<span class="badge blue">scheduled ${esc(fmtTime(i.scheduledFor))}</span>` : ''}
        ${i.dependencies?.length ? `<span class="badge neutral">${i.dependencies.length} dependency</span>` : ''}
        ${i.status === 'waiting' ? `<button class="btn small" data-release-prompt="${esc(i.id)}">Release to queue</button>` : ''}
      </div>
    </div></article>`;
}
function renderBacklog() {
  const all = state.backlogItems;
  const base = state.backlogId === 'all' ? all : all.filter((i) => i.backlogId === state.backlogId);
  const counts = { all: base.length, in_progress: 0, done: 0, blocked: 0, pending: 0, action_required: 0, cancelled: 0 };
  for (const i of base) { const c = i.ownerCategory || categoryOf(i.status); if (counts[c] !== undefined) counts[c]++; }
  const items = filteredBacklogItems();
  const collectionChips = `<button class="chip ${state.backlogId === 'all' ? 'active' : ''}" data-backlog-filter="all">All <span class="n">${all.length}</span></button>` +
    state.backlogs.filter((b) => !b.archivedAt).map((b) => `<button class="chip ${state.backlogId === b.id ? 'active' : ''}" data-backlog-filter="${esc(b.id)}">${esc(b.name)} <span class="n">${b.total}</span></button>`).join('');
  const categoryChips = Object.entries(STATUS).map(([key, s]) => `<button class="chip ${state.backlogCategory === key ? 'active' : ''}" data-backlog-category="${key}"><span class="status st-${key}" style="padding:0;border:0;background:transparent;">${esc(s.label)}</span><span class="n">${counts[key]}</span></button>`).join('');
  const selected = state.backlogSelected;
  const bulk = selected.size ? `<div class="bulk-bar"><strong>${selected.size} selected</strong><button class="btn small" data-bulk-move>Move to…</button><button class="btn small" data-bulk-priority>Set priority…</button><button class="btn small danger" data-bulk-cancel>Cancel selected</button><button class="btn small ghost" data-bulk-clear>Clear</button></div>` : '';
  const listHtml = items.length ? items.map(backlogItemHtml).join('') : '<div class="empty"><h3>No prompts here</h3><p>Add to a backlog from the chat composer or choose another collection.</p><button class="btn primary" data-view="chat">Start a chat</button></div>';
  let content = listHtml;
  if (state.backlogMode === 'kanban') {
    const cols = ['pending','in_progress','action_required','blocked','done','cancelled'];
    content = `<div class="kanban">${cols.map((cat) => { const col = items.filter((i) => (i.ownerCategory || categoryOf(i.status)) === cat); const label = cat === 'cancelled' ? 'Cancelled' : STATUS[cat].label; return `<section class="kanban-col" aria-label="${esc(label)}"><h3>${statusBadge(cat, cat)} <span class="muted">${col.length}</span></h3>${col.map(backlogItemHtml).join('') || '<div class="muted small" style="padding:6px;">Nothing here</div>'}</section>`; }).join('')}</div>`;
  }
  $('#v3-view').innerHTML = `<div class="view-inner wide">
    <div class="view-title-row"><div><h2>Backlog</h2><p>Prompts are managed here and executed by the same durable scheduler — never a second queue.</p></div>
      <div class="row"><button class="btn" data-open-new-backlog>＋ New backlog</button><button class="btn primary" data-view="chat">New prompt</button></div></div>
    <div class="filters">${collectionChips}</div>
    <div class="filters">${categoryChips}</div>
    <div class="tools"><input id="v3-backlog-q" type="search" placeholder="Search backlog…" value="${esc(state.backlogQuery)}" aria-label="Search backlog" />
      <button class="btn small ${state.backlogMode === 'list' ? 'primary' : ''}" data-backlog-mode="list">List</button>
      <button class="btn small ${state.backlogMode === 'kanban' ? 'primary' : ''}" data-backlog-mode="kanban">Kanban</button></div>
    ${bulk}${content}</div>`;
}
async function createBacklogFromModal() {
  const name = $('#new-backlog-name')?.value.trim(); if (!name) { toast('Name is required'); return; }
  try {
    await post('/api/v1/backlogs', {
      name, description: $('#new-backlog-desc')?.value.trim() || null,
      scopeType: $('#new-backlog-scope')?.value || 'workspace',
      scopeId: $('#new-backlog-scope-id')?.value.trim() || (state.projectId && $('#new-backlog-scope')?.value === 'project' ? state.projectId : null),
    });
    closeModal(); await loadBacklog(); toast('Backlog created.');
  } catch (error) { toast(error.message); }
}
function openNewBacklogModal() {
  openModal(`<h2 id="v3-modal-title">New backlog</h2><p>Name a collection for prompt groups — General, Shall Development, Kiorly Launch, Scheduled Instructions, anything that fits your work.</p>
    <div class="form-row"><label for="new-backlog-name">Name</label><input class="input" id="new-backlog-name" maxlength="120" placeholder="e.g. Shall Development" /></div>
    <div class="form-row"><label for="new-backlog-desc">Description</label><input class="input" id="new-backlog-desc" maxlength="500" placeholder="What belongs here?" /></div>
    <div class="form-row"><label for="new-backlog-scope">Scope</label><select class="select" id="new-backlog-scope"><option value="workspace">Workspace</option><option value="project">Project</option><option value="owner">Owner</option><option value="repository">Repository</option><option value="team">Team</option><option value="agent">Agent</option><option value="initiative">Initiative</option><option value="custom">Custom</option></select></div>
    <div class="form-row"><label for="new-backlog-scope-id">Scope id (optional)</label><input class="input" id="new-backlog-scope-id" placeholder="${esc(state.projectId || 'project or team id')}" /></div>
    <div class="form-actions"><button class="btn" id="new-backlog-cancel">Cancel</button><button class="btn primary" id="new-backlog-save">Create backlog</button></div>`);
  $('#new-backlog-cancel').onclick = closeModal;
  $('#new-backlog-save').onclick = createBacklogFromModal;
  $('#new-backlog-name').focus();
}

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------
function renderCriterion(c) {
  const removed = c.scopeState === 'removed';
  const cat = c.status === 'verified' ? 'done' : c.status === 'failed' ? 'blocked' : c.status === 'blocked' ? 'blocked' : c.status === 'in_progress' ? 'in_progress' : 'pending';
  return `<div class="criterion ${removed ? 'removed' : ''}">
    <div class="criterion-main"><div class="criterion-title">${esc(c.criterion)} <span class="muted">· weight ${esc(c.weight)} · ${esc(c.scopeState)}</span></div>
      ${c.whyItMatters ? `<div class="criterion-evidence">${esc(c.whyItMatters)}</div>` : ''}
      ${c.evidence ? `<div class="criterion-evidence">Evidence: ${esc(c.evidence)} ${c.verifiedBy ? '— ' + esc(c.verifiedBy) : ''} ${c.verifiedAt ? '· ' + esc(fmtTime(c.verifiedAt)) : ''}</div>` : ''}</div>
    <div class="criterion-actions"><span class="status st-${cat}">${esc(c.status)}</span>
      ${removed ? '' : c.status === 'verified'
        ? `<button class="btn small ghost" data-reopen-criterion="${esc(c.id)}" data-prompt-id="${esc(c.promptId)}">Reopen</button>`
        : `<button class="btn small" data-verify-criterion="${esc(c.id)}" data-prompt-id="${esc(c.promptId)}">Verify…</button>`}
      ${removed ? '' : `<button class="btn small ghost" data-remove-criterion="${esc(c.id)}" data-prompt-id="${esc(c.promptId)}">Remove scope</button>`}</div></div>`;
}
function progressDetailHtml(d) {
  const s = d;
  const pct = s.measuring ? s.percent : null;
  const criteria = (s.criteria || []).map(renderCriterion).join('');
  const events = (s.events || []).slice(-12).reverse().map((e) => `<div class="event-row">${esc(fmtTime(e.createdAt))} · ${esc(e.kind)} ${e.details?.reason ? '· ' + esc(e.details.reason) : ''}</div>`).join('');
  return `<div class="progress-summary-line">
      <span><strong>${pct == null ? 'Assessing scope' : pct + '% verified'}</strong></span>
      <div class="progress-bar" role="progressbar" aria-label="Verified completion" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct == null ? 0 : pct}"><i style="width:${pct == null ? 0 : pct}%"></i></div>
      <span>${s.verifiedWeight}/${s.totalWeight} weight verified</span>
      ${s.scopeChanged ? `<span class="badge accent">scope changed +${esc(s.addedWeight)} / −${esc(s.removedWeight)}</span>` : ''}</div>
    ${s.measuring ? '' : '<p class="muted small">Progress is not measurable yet. Add weighted acceptance criteria before any completion percentage is shown.</p>'}
    <div class="criteria-list">${criteria || '<div class="muted small">No acceptance criteria defined for this prompt.</div>'}</div>
    <div class="row"><button class="btn small" data-add-scope data-prompt-id="${esc(s.promptId)}">Add scope criterion</button>
      <button class="btn small ghost" data-open-conversation="${esc(state.progress.find((p) => p.id === s.promptId)?.conversationId || '')}">Open conversation</button>
      ${s.status === 'failed' || s.status === 'blocked' ? `<button class="btn small" data-retry-prompt="${esc(s.promptId)}">Retry</button>` : ''}</div>
    ${events ? `<details style="margin-top:10px;"><summary class="small muted">Scope &amp; evidence history</summary><div class="event-list">${events}</div></details>` : ''}`;
}
function progressRowHtml(p) {
  const open = state.progressExpanded.has(p.id);
  const detail = state.progressDetails[p.id];
  return `<div class="progress-prompt" data-progress-row="${esc(p.id)}"><details data-progress-id="${esc(p.id)}" ${open ? 'open' : ''}>
    <summary><span class="progress-title">${esc(p.title)}</span>
      ${statusBadge(p.ownerCategory, p.status)}
      ${p.categories.filter((c) => c !== p.ownerCategory).map((c) => `<span class="badge neutral" title="Contains ${esc(STATUS[c]?.label || c)}">${esc(STATUS[c]?.label || c)}</span>`).join('')}
      <span class="progress-percent">${p.measuring ? `${p.percent}%` : 'Assessing scope'}</span>
      ${p.openActions ? `<span class="badge orange">${p.openActions} action${p.openActions > 1 ? 's' : ''}</span>` : ''}</summary>
    <div class="progress-detail" data-progress-body="${esc(p.id)}">${detail ? progressDetailHtml(detail) : '<div class="muted small" style="padding:12px 0;">Loading verified scope…</div>'}</div>
    </details></div>`;
}
function renderProgress() {
  const chips = ['all', ...Object.keys(STATUS)].map((cat) => {
    const active = cat === 'all' ? state.progressFilters.size === 0 : state.progressFilters.has(cat);
    const label = cat === 'all' ? 'All' : STATUS[cat].label;
    const n = cat === 'all' ? state.progressCounts.all : state.progressCounts[cat];
    return `<button class="chip ${active ? 'active' : ''}" data-progress-filter="${cat}"><span class="${cat === 'all' ? '' : 'status st-' + cat}" style="${cat === 'all' ? '' : 'padding:0;border:0;background:transparent;'}">${esc(label)}</span><span class="n">${n ?? 0}</span></button>`;
  }).join('');
  const rows = state.progress.length ? state.progress.map(progressRowHtml).join('') : `<div class="empty"><h3>No prompts match this view</h3><p>Submit a prompt in a conversation or clear the current filters.</p><button class="btn primary" data-view="chat">Open chat</button></div>`;
  const focus = document.activeElement?.id === 'v3-progress-q';
  const selectionStart = focus ? document.activeElement.selectionStart : null;
  $('#v3-view').innerHTML = `<div class="view-inner wide">
    <div class="view-title-row"><div><h2>Progress</h2><p>Verified completion only: 100 × verified acceptance weight / approved current scope weight.</p></div>
      <div class="row"><button class="btn small" data-expand="all">Expand all</button><button class="btn small" data-expand="none">Collapse all</button><button class="btn small" data-expand="active">Active</button><button class="btn small" data-expand="blocked">Blocked</button><button class="btn small" data-expand="actions">Action required</button></div></div>
    <div class="filters">${chips}</div>
    <div class="tools"><input id="v3-progress-q" type="search" placeholder="Search prompts, tasks, requirements, files, PRs, ids…" value="${esc(state.progressQuery)}" aria-label="Search progress" />
      <span class="muted small">${state.progress.length} prompt${state.progress.length === 1 ? '' : 's'} shown${state.progressFilters.size ? ' · child statuses keep their parent visible' : ''}</span></div>
    ${rows}</div>`;
  if (focus) { const q = $('#v3-progress-q'); q.focus(); try { q.setSelectionRange(selectionStart, selectionStart); } catch { /* ignore */ } }
  for (const p of state.progress) if (state.progressExpanded.has(p.id) && !state.progressDetails[p.id]) loadProgressDetail(p.id, { silent: true });
}
async function loadProgress({ silent = false } = {}) {
  clearTimeout(state.progressTimer);
  const el = $('#v3-view');
  const scrollBefore = el.scrollTop;
  const params = { q: state.progressQuery, category: [...state.progressFilters].join(',') };
  const data = await api('/api/v1/progress' + projectQuery(params));
  state.progress = data.prompts || []; state.progressCounts = data.counts || state.progressCounts;
  renderProgress();
  if (sidebarModelAvailable()) renderSidebarModel();
  if (silent) el.scrollTop = scrollBefore;
  if (state.view === 'progress') state.progressTimer = setTimeout(() => { if (state.view === 'progress') loadProgress({ silent: true }).catch(() => {}); }, 5000);
}
async function loadProgressDetail(id, { silent = false } = {}) {
  if (state.progressDetailLoading.has(id)) return;
  state.progressDetailLoading.add(id);
  try {
    const detail = await api(`/api/v1/prompts/${encodeURIComponent(id)}/progress` + (state.projectId ? `?projectId=${encodeURIComponent(state.projectId)}` : ''));
    state.progressDetails[id] = detail;
    const body = document.querySelector(`[data-progress-body="${CSS.escape(id)}"]`);
    if (body) body.innerHTML = progressDetailHtml(detail);
  } catch (error) { if (!silent) toast(error.message); }
  finally { state.progressDetailLoading.delete(id); }
}
async function verifyCriterion(id, promptId) {
  if (!state.projectId) { toast('Select a project first.'); return; }
  const evidence = prompt('Paste the verification evidence (test output, commit, file path, link, reviewer note):');
  if (!evidence || !evidence.trim()) return;
  try {
    await post(`/api/v1/criteria/${encodeURIComponent(id)}/verify`, { projectId: state.projectId, evidence: evidence.trim(), verifiedBy: 'owner' });
    await loadProgressDetail(promptId); await loadProgress({ silent: true }); toast('Criterion verified with evidence.');
  } catch (error) { toast(error.message); }
}
async function reopenCriterion(id, promptId) {
  const reason = prompt('Why is this criterion reopened?', 'Evidence needs re-verification');
  if (reason == null) return;
  try { await post(`/api/v1/criteria/${encodeURIComponent(id)}/reopen`, { projectId: state.projectId, reason: reason || 'reopened by owner' }); await loadProgressDetail(promptId); await loadProgress({ silent: true }); toast('Criterion reopened.'); }
  catch (error) { toast(error.message); }
}
async function removeCriterion(id, promptId) {
  const reason = prompt('Why is this criterion removed from approved scope?', 'Out of approved scope');
  if (reason == null) return;
  try { await post(`/api/v1/criteria/${encodeURIComponent(id)}/remove`, { projectId: state.projectId, reason: reason || 'removed from approved scope' }); await loadProgressDetail(promptId); await loadProgress({ silent: true }); toast('Scope removed; progress recalculated.'); }
  catch (error) { toast(error.message); }
}
async function addScope(promptId) {
  if (!state.projectId) { toast('Select a project first.'); return; }
  const criterion = prompt('Describe the new acceptance criterion:'); if (!criterion || !criterion.trim()) return;
  const weightRaw = prompt('Approved weight (relative importance, > 0):', '10'); if (weightRaw == null) return;
  const weight = Number(weightRaw); if (!Number.isFinite(weight) || weight <= 0) { toast('Weight must be a positive number.'); return; }
  try { await post(`/api/v1/prompts/${encodeURIComponent(promptId)}/criteria`, { projectId: state.projectId, criteria: [{ criterion: criterion.trim(), weight, addedScope: true }] }); await loadProgressDetail(promptId); await loadProgress({ silent: true }); toast('Scope added; progress recalculated transparently.'); }
  catch (error) { toast(error.message); }
}
function saveExpanded() { localStorage.setItem('shall.v3.expanded', JSON.stringify([...state.progressExpanded])); }

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
async function loadActions() {
  const data = await api('/api/v1/inbox' + projectQuery({ status: 'open' }));
  state.actions = data.items || []; state.actionCounts = data.counts?.open ?? state.actions.length;
  renderActions(); renderNav();
}
function renderActions() {
  const items = state.actions;
  const html = items.length ? items.map((a) => `<article class="action-item" data-action-id="${esc(a.id)}">
    <div class="action-main"><div class="action-title">${esc(a.title)}</div>
      <div class="action-detail">${esc(a.detail || 'The agent needs your decision to continue safely.')}</div>
      <div class="backlog-meta"><span class="badge orange">${esc(a.source === 'manual_proposal' ? 'manual approval' : a.source === 'approval' ? 'approval' : a.kind)}</span>${a.promptTitle ? `<span>${esc(a.promptTitle)}</span>` : ''}<span>from ${esc(a.requestedBy || 'agent')}</span>${a.createdAt ? `<span>${esc(fmtTime(a.createdAt))}</span>` : ''}${a.expiresAt ? `<span>expires ${esc(fmtTime(a.expiresAt))}</span>` : ''}${a.requiresReauthentication ? '<span class="badge red">reauthentication required</span>' : ''}</div>
      ${(a.options || []).length ? `<div class="muted small" style="margin-top:7px;">Options: ${a.options.map((o) => esc(typeof o === 'string' ? o : o.label || o.value || JSON.stringify(o))).join(' · ')}</div>` : ''}
      <div class="row" style="margin-top:10px;"><button class="btn small primary" data-resolve-action="${esc(a.id)}" data-status="resolved">Approve / Resolve</button><button class="btn small" data-resolve-action="${esc(a.id)}" data-status="rejected">Reject</button>${a.source === 'approval' ? '' : `<button class="btn small ghost" data-resolve-action="${esc(a.id)}" data-status="deferred">Defer</button>`}${a.promptId ? `<button class="btn small ghost" data-open-progress="${esc(a.promptId)}">View progress</button>` : ''}</div>
    </div></article>`).join('') : `<div class="empty"><h3>Nothing needs your decision</h3><p>Routine engineering decisions are handled within approved policy. New approvals, clarifications and sensitive requests will appear here with context.</p></div>`;
  $('#v3-view').innerHTML = `<div class="view-inner">
    <div class="view-title-row"><div><h2>Action Required</h2><p>${items.length ? `${items.length} open decision${items.length === 1 ? '' : 's'} waiting for the owner` : 'You are clear — no open owner decisions'}</p></div><button class="btn small" data-view="chat">Back to chat</button></div>
    <div class="filters"><span class="chip active"><span class="status st-action_required" style="border:0;background:transparent;padding:0;">Action Required From Me</span><span class="n">${items.length}</span></span></div>${html}</div>`;
}
async function resolveAction(id, status) {
  const item = state.actions.find((a) => a.id === id); if (!item) return;
  const label = status === 'resolved' ? 'Approve / resolve' : status === 'rejected' ? 'Reject' : 'Defer';
  if (!confirm(`${label} this action?\n\n${item.title}`)) return;
  if (item.requiresReauthentication && !confirm('This is a sensitive action. Confirm that you have reauthenticated as the owner to continue.')) return;
  try {
    if (item.source === 'approval') {
      const decision = status === 'resolved' ? 'approved' : 'rejected';
      await post(`/api/v1/approvals/${encodeURIComponent(item.refId)}/decide`, { decision, decidedBy: 'owner' });
    } else if (item.source === 'manual_proposal') {
      await post(`/api/v1/permission-proposals/${encodeURIComponent(item.refId)}/decide`, { decision: status === 'resolved' ? 'approve_once' : 'reject', note: status === 'resolved' ? 'Approved once from Action Required' : 'Rejected from Action Required' });
    } else {
      await post(`/api/v1/action-items/${encodeURIComponent(item.refId)}/resolve`, { status, resolvedBy: 'owner', reauthenticated: item.requiresReauthentication ? true : undefined, resolution: { decision: status, by: 'owner' } });
    }
    toast('Action ' + status + '. The authoritative state has been updated.');
    await loadActions(); await refreshBadges();
  } catch (error) { toast(error.message); }
}

// ---------------------------------------------------------------------------
// Agents / Plugins / Artifacts / Automations
// ---------------------------------------------------------------------------
async function loadRoles() {
  try { const data = await api('/api/v1/workforce/roles'); if (!authContentAllowed()) return; state.roles = data.roles || []; } catch { if (!authContentAllowed()) return; state.roles = []; }
  const sel = $('#v3-agent-select');
  if (!sel || !authContentAllowed()) return;
  sel.innerHTML = '<option value="">Automatic agent</option>' + state.roles.map((r) => `<option value="${esc(r.slug)}">${esc(r.name)}</option>`).join('');
}
async function loadAgents() {
  const data = await api('/api/v1/agent-integrations'); state.agents = data.agents || [];
  const cards = state.agents.length ? state.agents.map((a) => `<div class="card setting-card"><div class="row"><strong>${esc(a.display_name || a.name || a.agent_key)}</strong><span class="badge ${a.enabled ? 'green' : 'neutral'}">${a.enabled ? 'enabled' : a.selected ? 'selected' : 'not selected'}</span><span class="badge neutral">${esc(a.execution_mode || a.category || 'agent')}</span></div><p style="margin-top:7px;">${esc(a.health_status || a.status || 'status not yet verified')} · ${esc(a.version || 'version unknown')}</p><div class="muted small">Key ${esc(a.agent_key || a.key || '')}</div></div>`).join('') : '<div class="empty"><h3>No agents discovered</h3><p>Use the classic dashboard Integrations view to discover installed agents.</p><a class="btn" href="/classic#integrations">Open Integrations</a></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Agents</h2><p>Selected agents can receive work; automatic routing picks the strongest eligible capacity.</p></div><button class="btn" onclick="location.href='/classic#integrations'">Discover agents</button></div><div class="setting-grid">${cards}</div></div>`;
}
// ---------------------------------------------------------------------------
// V6.5 §5/6 — Plugins → Discover (grouped catalog from GET /api/v1/plugins/catalog
// + /api/v1/plugins/adapters/status) and the composer-adjacent Tools picker.
// pluginDiscover.js owns every string of markup, escaping, search, state
// reducers, grouping, details and keyboard helpers. This host owns the API
// responses, event delegation, persistence mirror and focus restoration.
// All module references are typeof-guarded so the older static/VM harnesses
// that strip import declarations keep exercising the rest of the client.
// ---------------------------------------------------------------------------
let pluginsTab = 'discover';
let pluginsLoadError = null;
let discoverUi = null;
let discoverModel = null;
let discoverData = { catalog: null, adapters: null, loaded: false, loading: false, catalogError: null, adaptersError: null, loadedAt: 0 };
let discoverLoadPromise = null;
let toolsPickerUi = null;
let toolsPickerModel = null;
let toolsScopeKey = null;
let toolsHostBound = false;
let pluginLastOperations = {};

function pluginDiscoverAvailable() {
  return typeof createDiscoverState === 'function' && typeof discoverReducer === 'function'
    && typeof buildDiscoverModel === 'function' && typeof renderDiscover === 'function';
}
function pluginErrorMessage(error) { return String(error && error.message ? error.message : (error || 'Request failed')); }

function discoverStateFromStorage() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('shall.v3.pluginDiscover') || 'null'); } catch { saved = null; }
  const src = saved && typeof saved === 'object' ? saved : {};
  return {
    favorites: Array.isArray(src.favorites) ? src.favorites.filter((x) => typeof x === 'string') : [],
    recents: Array.isArray(src.recents) ? src.recents.filter((x) => typeof x === 'string') : [],
    layout: src.layout === 'grid' ? 'grid' : 'list',
  };
}
function ensureDiscoverUi() {
  if (!discoverUi && typeof createDiscoverState === 'function') discoverUi = createDiscoverState(discoverStateFromStorage());
  return discoverUi;
}
function persistDiscoverUi() {
  if (!discoverUi) return;
  try {
    localStorage.setItem('shall.v3.pluginDiscover', JSON.stringify({
      favorites: [...(discoverUi.favorites || [])],
      recents: [...(discoverUi.recents || [])],
      layout: discoverUi.layout === 'grid' ? 'grid' : 'list',
    }));
  } catch { /* localStorage is only a convenience mirror */ }
}
function normalizePluginCatalogPayload(raw) {
  const data = raw && typeof raw === 'object' && raw.catalog && typeof raw.catalog === 'object' ? raw.catalog : raw;
  if (!data) return null;
  if (Array.isArray(data)) return data.length ? { entries: data } : { entries: [] };
  if (!Array.isArray(data.entries)) return null;
  return { ...data, catalogVersion: data.catalogVersion ?? data.version ?? null };
}
function normalizePluginAdaptersPayload(raw) {
  const data = raw && typeof raw === 'object' && raw.adapters && typeof raw.adapters === 'object' ? raw.adapters : raw;
  if (!data || typeof data !== 'object') return null;
  if (Array.isArray(data)) return { records: data, tools: [] };
  if (data.records && typeof data.records === 'object') return { records: data.records, tools: Array.isArray(data.tools) ? data.tools : [] };
  return null;
}
function discoverAdaptersForView() {
  const adapters = discoverData.adapters;
  if (!adapters) return null;
  const ids = Object.keys(pluginLastOperations);
  if (!ids.length || !adapters.records) return adapters;
  const records = { ...adapters.records };
  for (const id of ids) {
    if (!records[id]) continue;
    records[id] = { ...records[id], lastOperation: records[id].lastOperation || pluginLastOperations[id] };
  }
  return { ...adapters, records };
}
function recordPluginOperation(pluginId, actionId, result) {
  const error = result && result.ok === false ? (result.error && typeof result.error === 'object' ? result.error : {}) : null;
  pluginLastOperations[pluginId] = {
    status: error ? 'error' : 'ok',
    title: actionId || 'Plugin action',
    actionId: actionId || null,
    summary: error ? String(error.message || 'The plugin action failed.') : 'Read-only plugin action completed.',
    at: new Date().toISOString(),
    remedy: error && error.remedy ? String(error.remedy) : null,
  };
}

function loadPluginExplorer({ force = false } = {}) {
  if (!pluginDiscoverAvailable()) return Promise.resolve(false);
  if (discoverData.loaded && !force) return Promise.resolve(true);
  if (discoverLoadPromise) return discoverLoadPromise;
  discoverData.loading = true;
  discoverLoadPromise = (async () => {
    const [catalogResult, adaptersResult] = await Promise.allSettled([
      api('/api/v1/plugins/catalog'),
      api('/api/v1/plugins/adapters/status'),
    ]);
    if (catalogResult.status === 'fulfilled') {
      const next = normalizePluginCatalogPayload(catalogResult.value);
      if (next) { discoverData.catalog = next; discoverData.catalogError = null; }
      else discoverData.catalogError = 'The runtime returned an unrecognized plugin catalog response.';
    } else {
      discoverData.catalogError = pluginErrorMessage(catalogResult.reason);
    }
    if (adaptersResult.status === 'fulfilled') {
      const next = normalizePluginAdaptersPayload(adaptersResult.value);
      if (next) { discoverData.adapters = next; discoverData.adaptersError = null; }
      else discoverData.adaptersError = 'The runtime returned an unrecognized adapter status response.';
    } else {
      discoverData.adaptersError = pluginErrorMessage(adaptersResult.reason);
    }
    discoverData.loaded = true; discoverData.loadedAt = Date.now();
    discoverData.loading = false;
    pluginExplorerUpdated();
    return true;
  })().catch(() => false).finally(() => { discoverData.loading = false; discoverLoadPromise = null; });
  return discoverLoadPromise;
}
function pluginExplorerUpdated() {
  syncToolsScope();
  renderToolsPickerHost();
  if (state.view === 'plugins' && pluginDiscoverAvailable()) {
    if (pluginsTab === 'installed') renderPluginsView(); else paintDiscoverHost();
  }
}
async function reloadPluginExplorer() {
  if (!pluginDiscoverAvailable()) return;
  await loadPluginExplorer({ force: true });
  if (state.view === 'plugins') renderPluginsView();
  syncToolsScope(); renderToolsPickerHost();
}

function paintDiscoverHost() {
  if (!pluginDiscoverAvailable()) return;
  const host = $('#v3-plugin-discover-host'); if (!host) return;
  if (!discoverData.catalog && discoverData.catalogError) {
    host.setAttribute?.('aria-busy', 'false');
    host.innerHTML = `<div class="empty"><h3>Plugin catalog unavailable</h3><p>${esc(discoverData.catalogError)}</p><button type="button" class="btn" data-plugin-discover-retry>Retry catalog</button></div>`;
    return;
  }
  if (!discoverData.loaded) {
    host.setAttribute?.('aria-busy', 'true');
    host.innerHTML = '<div class="card plugins-loading" role="status">Loading plugin catalog…</div>';
    return;
  }
  const ui = ensureDiscoverUi();
  discoverModel = buildDiscoverModel({ catalog: discoverData.catalog, adapters: discoverAdaptersForView(), state: ui });
  const warning = discoverData.adaptersError
    ? `<div class="plugins-note" role="status">Adapter runtime status is unavailable right now (${esc(discoverData.adaptersError)}). Showing the catalog snapshot only; no live health check is implied.</div>`
    : '';
  host.setAttribute?.('aria-busy', 'false');
  let html = renderDiscover({ model: discoverModel });
  const selectedId = discoverUi && discoverUi.selectedId ? String(discoverUi.selectedId) : '';
  if (selectedId) {
    const panel = pluginConnectionDetailHtml(selectedId);
    if (panel) {
      // Place the accounts panel inside the provider detail, right before its
      // existing Disconnect section; fall back to the detail's closing tag.
      const anchor = '<section class="shall-pd-detail-section" aria-labelledby="shall-pd-detail-disconnect-title">';
      const anchorAt = html.indexOf(anchor);
      if (anchorAt >= 0) html = `${html.slice(0, anchorAt)}${panel}${html.slice(anchorAt)}`;
      else {
        const closeAt = html.lastIndexOf('</aside>');
        html = closeAt >= 0 ? `${html.slice(0, closeAt)}${panel}${html.slice(closeAt)}` : `${html}${panel}`;
      }
    }
  }
  host.innerHTML = `${warning}${html}`;
  if (selectedId) pluginConnectionEnsureProviderDetail(selectedId);
}

function pluginsTabsHtml() {
  const tab = pluginsTab === 'installed' ? 'installed' : pluginsTab === 'connections' ? 'connections' : 'discover';
  const installed = (state.plugins || []).length;
  const connected = pluginConnectionConnectedCount();
  return `<div class="plugins-tabs" role="tablist" aria-label="Plugins sections">
    <button type="button" role="tab" class="btn ${tab === 'discover' ? 'primary' : 'ghost'}" data-plugin-tab="discover" aria-selected="${tab === 'discover' ? 'true' : 'false'}">Discover</button>
    <button type="button" role="tab" class="btn ${tab === 'connections' ? 'primary' : 'ghost'}" data-plugin-tab="connections" aria-selected="${tab === 'connections' ? 'true' : 'false'}">Connections${connected ? ` <span class="badge neutral">${connected}</span>` : ''}</button>
    <button type="button" role="tab" class="btn ${tab === 'installed' ? 'primary' : 'ghost'}" data-plugin-tab="installed" aria-selected="${tab === 'installed' ? 'true' : 'false'}">Installed <span class="badge neutral">${installed}</span></button>
  </div>`;
}
function pluginRegistryCardsHtml(items) {
  return items.length ? items.map((p) => {
    const permissions = Array.isArray(p.permissions) ? p.permissions : [];
    const versions = Array.isArray(p.versions) ? p.versions : [];
    return `<div class="card setting-card">
      <div class="row"><strong>${esc(p.name)}</strong><span class="badge ${p.enabled ? 'green' : p.state === 'suspended' ? 'red' : 'neutral'}">${esc(p.state)}</span><span class="badge neutral">${esc(p.type)}</span></div>
      <p style="margin-top:7px;">${esc(p.description || 'No description')}</p>
      <div class="muted small">${esc(p.id)} · v${esc(p.installedVersion)} · ${esc(p.publisher || 'owner')} · ${esc(p.source)} · API ${esc(p.apiVersion)}</div>
      <div class="muted small" style="margin-top:6px;">Permissions: ${permissions.length ? permissions.map((x) => `<span class="badge orange">${esc(x)}</span>`).join(' ') : '<span class="badge neutral">none declared</span>'}</div>
      <div class="row" style="margin-top:9px;">
        ${p.enabled ? `<button class="btn small" data-plugin-disable="${esc(p.id)}">Disable</button><button class="btn small ghost" data-plugin-suspend="${esc(p.id)}">Suspend</button>` : `<button class="btn small primary" data-plugin-enable="${esc(p.id)}">Review &amp; enable</button>`}
        <button class="btn small" data-plugin-config="${esc(p.id)}">Configure</button>
        ${versions.length > 1 ? `<button class="btn small" data-plugin-rollback="${esc(p.id)}">Rollback…</button>` : ''}
        <button class="btn small danger" data-plugin-remove="${esc(p.id)}">Remove</button></div>
      ${versions.length > 1 ? `<div class="muted small" style="margin-top:6px;">Versions: ${versions.map((v) => esc(v.version)).join(' · ')}</div>` : ''}
    </div>`;
  }).join('') : '<div class="empty"><h3>No plugins installed</h3><p>Install a validated manifest or create one below. Plugins start disabled; permissions must be explicitly reviewed before enablement. This registry does not execute arbitrary plugin code yet.</p></div>';
}
function pluginsInstalledInnerHtml(items, { withTabs = false } = {}) {
  const cards = pluginRegistryCardsHtml(items);
  const note = pluginsLoadError ? `<div class="plugins-note" role="status">Installed plugins could not be loaded: ${esc(pluginsLoadError)}</div>` : '';
  return `<div class="view-inner wide"><div class="view-title-row"><div><h2>Plugins</h2><p>Versioned manifests, explicit capabilities, permission review and audited lifecycle. Installs start disabled.</p></div><button class="btn primary" data-plugin-create>＋ Create plugin</button></div>${withTabs ? pluginsTabsHtml() : ''}${note}<div class="setting-grid">${cards}</div>
    <div class="card" style="margin-top:10px;"><strong>Runtime boundary</strong><div class="muted small" style="margin-top:5px;overflow-wrap:anywhere;">This slice implements manifest validation, registry install/configure/enable/disable/suspend/update/rollback/remove and permission acknowledgement. Arbitrary third-party code execution and OS sandboxing are not implemented, so no plugin action is advertised as executable.</div></div></div>`;
}
function renderPluginsView() {
  const view = $('#v3-view'); if (!view) return;
  if (!pluginDiscoverAvailable()) return;
  if (pluginsTab === 'installed') { view.innerHTML = pluginsInstalledInnerHtml(state.plugins || [], { withTabs: true }); return; }
  if (pluginsTab === 'connections') {
    view.innerHTML = `<div class="view-inner wide">${pluginsTabsHtml()}${pluginConnectionsViewHtml()}</div>`;
    return;
  }
  view.innerHTML = `<div class="view-inner wide">${pluginsTabsHtml()}<p class="plugins-note plugins-install-note">Catalog entries are references, not automatic installs. Enabling an adapter requires the Installed registry permission review. Account connections are available for OAuth providers from Connections or a provider's detail; other credential setup is not available in this build.</p><div id="v3-plugin-discover-host" aria-busy="${discoverData.loading ? 'true' : 'false'}"></div></div>`;
  paintDiscoverHost();
}
function setPluginsTab(tab) {
  const next = tab === 'installed' ? 'installed' : tab === 'connections' ? 'connections' : 'discover';
  if (pluginsTab === next) return;
  pluginsTab = next;
  if (!pluginDiscoverAvailable()) return;
  if (next === 'connections') {
    renderPluginsView();
    loadPluginConnections('', { force: true }).catch(() => {});
    return;
  }
  renderPluginsView();
  if (pluginsTab === 'discover' && !discoverData.loaded) { loadPluginExplorer(); }
}
async function loadPlugins() {
  if (!pluginDiscoverAvailable()) {
    const data = await api('/api/v1/plugins'); const items = data.plugins || []; state.plugins = items;
    $('#v3-view').innerHTML = pluginsInstalledInnerHtml(items);
    return;
  }
  pluginsLoadError = null;
  // Provider-filtered payloads belong to the workspace that loaded them. Drop
  // them when the Plugins view (re)loads — which includes a workspace switch —
  // so a detail can never show accounts from another workspace.
  for (const key of Object.keys(pluginConnectionCache)) {
    if (!key) continue;
    delete pluginConnectionCache[key];
    delete pluginConnectionPromises[key];
  }
  const returning = pluginConnectionConsumePendingReturn();
  renderPluginsView();
  const installed = api('/api/v1/plugins').then((data) => { state.plugins = data.plugins || []; })
    .catch((error) => { pluginsLoadError = pluginErrorMessage(error); });
  const loads = [installed, loadPluginExplorer({ force: true }), loadPluginConnections('', { force: true })];
  if (returning && returning.providerId) loads.push(loadPluginConnections(returning.providerId, { force: true }));
  await Promise.all(loads);
  if (returning) pluginConnectionFinalizeReturn(returning);
  renderPluginsView();
}
function isEditableTarget(target) {
  if (!target) return false;
  const tag = String(target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
}
function findPluginDiscoverButton(dataset) {
  const host = $('#v3-plugin-discover-host');
  if (!host || typeof host.querySelectorAll !== 'function' || !dataset) return null;
  const nodes = [...host.querySelectorAll('[data-pd-action]')];
  return nodes.find((b) => b.dataset && b.dataset.pdAction === dataset.pdAction
    && (dataset.pluginId === undefined || b.dataset.pluginId === dataset.pluginId)
    && (dataset.group === undefined || b.dataset.group === dataset.group)
    && (dataset.view === undefined || b.dataset.view === dataset.view)
    && (dataset.layout === undefined || b.dataset.layout === dataset.layout)
    && (dataset.tool === undefined || b.dataset.tool === dataset.tool)) || null;
}
function focusDiscoverAfterAction(previous) {
  const host = $('#v3-plugin-discover-host'); if (!host) return;
  const same = findPluginDiscoverButton(previous);
  if (same && typeof same.focus === 'function') { same.focus(); return; }
  if (discoverUi && discoverUi.selectedId && typeof host.querySelector === 'function') {
    const close = host.querySelector('[data-pd-action="close-detail"]');
    if (close && typeof close.focus === 'function') { close.focus(); return; }
  }
  const search = typeof host.querySelector === 'function' ? host.querySelector('#shall-pd-search') : null;
  if (search && typeof search.focus === 'function') { search.focus(); return; }
  const first = typeof host.querySelector === 'function' ? host.querySelector('button') : null;
  if (first && typeof first.focus === 'function') first.focus();
}
function handlePluginDiscoverInput(e) {
  if (!pluginDiscoverAvailable() || !e || !e.target) return false;
  if (state.view !== 'plugins' || pluginsTab !== 'discover' || e.target.id !== 'shall-pd-search') return false;
  discoverUi = discoverReducer(ensureDiscoverUi(), { type: 'discover.setQuery', query: e.target.value });
  paintDiscoverHost();
  const search = $('#shall-pd-search');
  if (search) {
    search.focus?.();
    try { search.setSelectionRange(search.value.length, search.value.length); } catch { /* focus is best-effort */ }
  }
  return true;
}
function handlePluginDiscoverKeydown(e) {
  if (!pluginDiscoverAvailable() || !e) return false;
  if (state.view !== 'plugins' || pluginsTab !== 'discover') return false;
  const ui = ensureDiscoverUi();
  const model = discoverModel || buildDiscoverModel({ catalog: discoverData.catalog, adapters: discoverAdaptersForView(), state: ui });
  const result = discoverKeydown(ui, e.key, { visibleIds: model.visibleIds || [], grid: ui.layout === 'grid', isEditable: isEditableTarget(e.target) });
  if (!result || !result.handled) return false;
  e.preventDefault?.();
  discoverUi = result.state;
  persistDiscoverUi();
  paintDiscoverHost();
  if (result.focus === 'search') {
    const s = $('#shall-pd-search');
    if (s) { s.focus?.(); try { s.setSelectionRange(s.value.length, s.value.length); } catch { /* best-effort */ } }
  } else if (result.focus && String(result.focus).startsWith('card:')) {
    const id = String(result.focus).slice(5);
    const host = $('#v3-plugin-discover-host');
    const buttons = host && typeof host.querySelectorAll === 'function' ? [...host.querySelectorAll('[data-pd-action="open"]')] : [];
    const btn = buttons.find((b) => b.dataset && b.dataset.pluginId === id);
    btn?.focus?.();
  } else if (result.state && result.state.selectedId) {
    focusDiscoverAfterAction(null);
  }
  return true;
}
function handlePluginDiscoverClick(t) {
  if (!pluginDiscoverAvailable() || !t || !t.dataset) return false;
  const action = t.dataset.pdAction || '';
  if (!action) return false;
  if (action === 'primary' || action === 'run-action') {
    runPluginDiscoverAction(t).catch((error) => toast(pluginErrorMessage(error)));
    return true;
  }
  if (action === 'disconnect') {
    const providerId = t.dataset.pluginId || '';
    const active = pluginConnectionActiveRecords(providerId);
    if (active.length) {
      const preferred = active.find((record) => record.isDefault === true) || active[0];
      pluginConnectionDisconnect(providerId, preferred.id).catch(() => {});
      return true;
    }
    toast('Disconnect is not available from this screen yet. No credential was changed.');
    return true;
  }
  const mapped = discoverActionFromDataset(t.dataset);
  if (!mapped) return false;
  discoverUi = discoverReducer(ensureDiscoverUi(), mapped);
  persistDiscoverUi();
  paintDiscoverHost();
  focusDiscoverAfterAction({ ...t.dataset });
  return true;
}
async function runPluginDiscoverAction(t) {
  if (!pluginDiscoverAvailable()) return;
  const intent = t.dataset.pdIntent || 'invoke';
  if (intent === 'check' || intent === 'retry') { await reloadPluginExplorer(); toast('Plugin status refreshed from the runtime.'); return; }
  if (intent === 'enable') {
    setPluginsTab('installed');
    toast('Review this plugin in Installed and acknowledge its permissions before enabling it.');
    return;
  }
  if (intent === 'setup') {
    const providerId = t.dataset.pluginId || '';
    if (pluginConnectionHasProvider(providerId)) { await beginPluginConnection(providerId); return; }
    toast('Credential setup is not available in this build yet. No connection was made.');
    return;
  }
  if (intent !== 'invoke') { toast('This action is not available in the current state.'); return; }
  const pluginId = t.dataset.pluginId || '';
  const actionId = t.dataset.actionId || '';
  if (!pluginId || !actionId) return;
  const previous = { ...t.dataset };
  try {
    t.disabled = true;
    t.setAttribute?.('aria-disabled', 'true');
    t.dataset.pdBusy = 'true';
    const response = await post(`/api/v1/plugins/${encodeURIComponent(pluginId)}/action`, { actionId, params: {} });
    if (response && response.ok === false) {
      const err = new Error((response.error && response.error.message) || 'The plugin action failed.');
      if (response.error && response.error.code) err.code = response.error.code;
      throw err;
    }
    recordPluginOperation(pluginId, actionId, response);
    await loadPluginExplorer({ force: true });
    toast('Read-only plugin action completed.');
  } catch (error) {
    recordPluginOperation(pluginId, actionId, { ok: false, error: { message: pluginErrorMessage(error) } });
    await loadPluginExplorer({ force: true });
    toast(pluginErrorMessage(error));
  }
  if (state.view === 'plugins' && pluginsTab === 'discover') {
    paintDiscoverHost();
    const reopened = findPluginDiscoverButton(previous);
    if (reopened && typeof reopened.focus === 'function') reopened.focus();
  }
}

// --- Composer-adjacent Tools picker (only the actual enabled-adapter tools) ---
function toolsScopeRestrictions() {
  const ws = (state.workspaces || []).find((w) => w && w.id === state.workspaceId) || null;
  const project = (state.projects || []).find((p) => p && p.id === state.projectId) || null;
  const sel = $('#v3-agent-select');
  const agentId = sel && sel.value ? String(sel.value) : '';
  let agentLabel = agentId;
  if (agentId && sel && Array.isArray(sel.options)) {
    const opt = [...sel.options].find((o) => o && o.value === agentId);
    if (opt && opt.textContent) agentLabel = String(opt.textContent);
  }
  return {
    workspace: ws ? { id: String(ws.id), label: String(ws.name || ws.id) } : null,
    project: project ? { id: String(project.id), label: String(project.name || project.id) } : null,
    agent: agentId ? { id: agentId, label: agentLabel || agentId } : null,
  };
}
function ensureToolsPickerUiState() {
  if (!toolsPickerUi && typeof createToolsPickerState === 'function') toolsPickerUi = createToolsPickerState({});
  return toolsPickerUi;
}
function syncToolsScope() {
  if (typeof toolsPickerReducer !== 'function' || typeof createToolsPickerState !== 'function') return;
  const restrictions = toolsScopeRestrictions();
  const key = JSON.stringify(restrictions);
  if (key === toolsScopeKey) return;
  toolsScopeKey = key;
  toolsPickerUi = toolsPickerReducer(ensureToolsPickerUiState(), { type: 'tools.clearRestrictions' });
  toolsPickerUi = toolsPickerReducer(toolsPickerUi, { type: 'tools.setRestrictions', restrictions });
}
function syncToolsForRoute() { syncToolsScope(); renderToolsPickerHost(); }
function ensureToolsPickerUi() {
  if (typeof renderToolsPicker !== 'function') return null;
  let host = $('#v3-tools-picker');
  if (!host) {
    const wrap = $('#v3-composer-wrap');
    const composer = wrap && typeof wrap.querySelector === 'function' ? wrap.querySelector('.composer') : null;
    if (!wrap || !composer || typeof document.createElement !== 'function') return null;
    host = document.createElement('div');
    host.id = 'v3-tools-picker';
    host.className = 'composer-tools';
    try { wrap.insertBefore(host, composer); } catch { return null; }
  }
  if (!toolsHostBound && host && typeof host.addEventListener === 'function') {
    toolsHostBound = true;
    host.addEventListener('click', handleToolsPickerClick);
    host.addEventListener('input', handleToolsPickerInput);
    host.addEventListener('keydown', handleToolsPickerKeydown);
  }
  return host;
}
function renderToolsPickerHost() {
  if (typeof renderToolsPicker !== 'function' || typeof buildToolsPickerModel !== 'function') return;
  const host = ensureToolsPickerUi(); if (!host) return;
  if (!authContentAllowed()) { host.innerHTML = ''; host.hidden = true; return; }
  host.hidden = false;
  if (!discoverData.loaded) {
    host.innerHTML = '<div class="composer-tools-loading muted small" role="status">Loading tools…</div>';
    return;
  }
  syncToolsScope();
  const adapters = discoverAdaptersForView();
  const tools = adapters && Array.isArray(adapters.tools) ? adapters.tools : [];
  toolsPickerModel = buildToolsPickerModel({ tools, adapters, catalog: discoverData.catalog, state: ensureToolsPickerUiState() });
  const warning = discoverData.adaptersError
    ? `<p class="composer-tools-warning muted small" role="status">Enabled tools could not be loaded (${esc(discoverData.adaptersError)}). No plugin tools are claimed available.</p>`
    : '';
  host.innerHTML = `${warning}${renderToolsPicker({ model: toolsPickerModel })}`;
}
function focusToolsPickerAfterRender(previous) {
  const host = $('#v3-tools-picker'); if (!host) return;
  if (!toolsPickerUi || toolsPickerUi.open !== true) { const tr = $('#shall-pd-tools-trigger'); if (tr) tr.focus?.(); return; }
  let target = null;
  if (typeof host.querySelectorAll === 'function' && previous) {
    target = [...host.querySelectorAll('[data-pd-action]')].find((b) => b.dataset && b.dataset.pdAction === previous.pdAction && b.dataset.tool === previous.tool) || null;
  }
  // A click can disable the control it came from (e.g. Reset tool choices when
  // nothing is left to reset). A disabled button cannot take focus, so fall
  // back to the dialog search field — it keeps keyboard focus inside the host
  // and its Escape handler working.
  if (!target || target.disabled) target = $('#shall-pd-tools-search');
  if (!target) target = $('#shall-pd-tools-trigger');
  if (target) target.focus?.();
}
function handleToolsPickerClick(e) {
  if (typeof toolsActionFromDataset !== 'function' || typeof toolsPickerReducer !== 'function' || !e || !e.target) return false;
  const btn = typeof e.target.closest === 'function' ? e.target.closest('[data-pd-action]') : null;
  if (!btn || !btn.dataset) return false;
  const action = btn.dataset.pdAction || '';
  if (!action.startsWith('tools-')) return false;
  const previous = { ...btn.dataset };
  const mapped = toolsActionFromDataset(btn.dataset);
  if (!mapped) return false;
  toolsPickerUi = toolsPickerReducer(ensureToolsPickerUiState(), mapped);
  renderToolsPickerHost();
  if (toolsPickerUi.open === true && (mapped.type === 'tools.toggleOpen' || mapped.type === 'tools.open')) {
    const search = $('#shall-pd-tools-search'); if (search) search.focus?.();
  } else if (toolsPickerUi.open !== true) {
    const trigger = $('#shall-pd-tools-trigger'); if (trigger) trigger.focus?.();
  } else focusToolsPickerAfterRender(previous);
  return true;
}
function handleToolsPickerInput(e) {
  if (typeof toolsPickerReducer !== 'function' || !e || !e.target) return false;
  if (e.target.id !== 'shall-pd-tools-search') return false;
  toolsPickerUi = toolsPickerReducer(ensureToolsPickerUiState(), { type: 'tools.setQuery', query: e.target.value });
  renderToolsPickerHost();
  const search = $('#shall-pd-tools-search');
  if (search) {
    search.focus?.();
    try { search.setSelectionRange(search.value.length, search.value.length); } catch { /* best-effort */ }
  }
  return true;
}
function handleToolsPickerKeydown(e) {
  if (typeof toolsPickerKeydown !== 'function' || typeof toolsPickerReducer !== 'function' || !e) return false;
  const result = toolsPickerKeydown(ensureToolsPickerUiState(), e.key, { isEditable: isEditableTarget(e.target) });
  if (!result || !result.handled) return false;
  e.preventDefault?.();
  toolsPickerUi = result.state;
  renderToolsPickerHost();
  if (result.focus === 'trigger') { const t = $('#shall-pd-tools-trigger'); if (t) t.focus?.(); }
  else if (result.focus === 'tools-search') { const s = $('#shall-pd-tools-search'); if (s) s.focus?.(); }
  return true;
}

// ---------------------------------------------------------------------------
// V6.5 §6.4 — Plugin connections / accounts. The runtime owns the OAuth
// lifecycle (begin → provider → callback) and returns only safe public
// connection metadata. This host renders provider/account states in the
// Plugins → Connections tab and inside a provider's Discover detail, starts
// browser authorization through POST /connections/:provider/begin, switches
// the default account and disconnects with explicit confirmation plus the
// provider's own revocation instructions. Tokens never enter this module:
// payloads are copied through a strict field allow-list before rendering, the
// authorization URL (which contains state) is only handed to location.assign,
// and result messages come from a safe code allow-list — never raw query text.
// ---------------------------------------------------------------------------
let pluginConnectionCache = {};
let pluginConnectionPromises = {};
let pluginConnectionUi = { result: null, lastRevocation: null, busy: {} };
let pluginConnectionPendingReturn = null;
let pluginConnectionWindowIdValue = null;
const PLUGIN_CONNECTION_MARKERS = ['return', 'connected', 'limited', 'denied', 'error', 'retry'];
const PLUGIN_CONNECTION_QUERY_KEYS = ['pluginConnection', 'pluginConnectionProvider', 'pluginConnectionCode'];
const PLUGIN_CONNECTION_ATTEMPT_KEY = 'shall.v3.pluginConnectionAttempt';
const PLUGIN_CONNECTION_WINDOW_KEY = 'shall.v3.pluginConnectionWindow';
const PLUGIN_CONNECTION_CODE_MESSAGES = {
  configuration_required: 'This provider is not configured in this runtime yet. No account was connected. Add its public OAuth client ID and redirect URI to SHALL_PLUGIN_CONNECTION_FLOWS, then begin connect again.',
  authorization_denied: 'Authorization was denied at the provider. No account was connected. You can try again.',
  authorization_failed: 'The provider did not complete authorization. No account was connected. Try again.',
  attempt_expired: 'The connection attempt expired. Begin connect again to get a fresh authorization link.',
  attempt_replayed: 'That authorization link was already used. Begin connect again for a new attempt.',
  state_mismatch: 'The callback did not match a pending attempt in this runtime. Begin connect again.',
  missing_state: 'The callback was missing its state. Begin connect again.',
  callback_mismatch: 'The provider callback did not match the registered redirect URI. Begin connect again.',
  provider_mismatch: 'The callback provider did not match the pending attempt. Begin connect again.',
  credential_expired: 'The stored credential expired. Reconnect this account.',
  credential_missing: 'The stored credential is missing from the vault. Reconnect this account.',
  reconnect_required: 'This account must be reconnected before it can be used.',
  storage_failed: 'The credential could not be stored in the secure vault. No account was connected. Check that the vault is available, then retry.',
  not_connected: 'No account is connected yet. Begin connect to start.',
  identity_unverified: 'The provider did not return a verified identity. No account was connected.',
  scopes_unverified: 'The provider did not report granted scopes. No account was connected.',
  no_useful_capability: 'No useful capability was granted. No account was connected.',
  refresh_failed: 'Refreshing the credential failed. Reconnect this account.',
  unknown_provider: 'This provider is not registered in the runtime. Refresh the accounts list.',
  not_found: 'That connection was not found in this workspace. Refresh the accounts list.',
  return_target_mismatch: 'The connection return target did not match the originating window. Begin connect again.',
  user_switched: 'The signed-in account changed during the attempt. Begin connect again from the current account.',
  workspace_not_found: 'That workspace is not available to this account.',
  workspace_unavailable: 'No active workspace is available for this account.',
  invalid_request: 'The connection request was not valid.',
  invalid_body: 'The connection request body was not valid.',
  operation_failed: 'The connection operation failed. Try again.',
  invalid_authorization_url: 'The runtime did not return a safe authorization URL (https, or loopback http for local tests). This provider is not configured for browser authorization yet. No account was connected.',
  invalid_response: 'The runtime returned an unrecognized connection response. No account was connected.',
  'auth/not-signed-in': 'Sign in to manage plugin accounts.',
  'authz/route-not-wired': 'Only the instance owner can manage plugin connections from this screen.',
  'session/locked': 'The session is locked. Unlock it to manage plugin accounts.',
};

function pluginConnectionKnownCode(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(PLUGIN_CONNECTION_CODE_MESSAGES, code) ? code : '';
}
function pluginConnectionCodeMessage(code) {
  return PLUGIN_CONNECTION_CODE_MESSAGES[code] || 'The connection request failed. No change was confirmed. Refresh the account list and try again.';
}
function pluginConnectionSafeCodeValue(value) {
  const raw = String(value || '').trim();
  return /^[a-z][a-z0-9_]{0,63}$/.test(raw) ? raw : '';
}
function pluginConnectionSafeProviderId(value) {
  const raw = String(value || '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(raw) ? raw : '';
}
function pluginConnectionSafeHttps(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol === 'https:') return url.href;
  } catch { /* not a URL */ }
  return '';
}
function pluginConnectionAuthorizationUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.username || url.password) return '';
    const host = url.hostname.toLowerCase();
    const loopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    if (url.protocol === 'https:') return url.href;
    if (url.protocol === 'http:' && loopback) return url.href;
  } catch { /* not a URL */ }
  return '';
}

// --- allow-listed payload copies: tokens and unknown fields never reach state/DOM
function pluginConnectionStringList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string').slice(0, 100) : [];
}
function pluginConnectionSafeAccount(account) {
  if (!account || typeof account !== 'object' || Array.isArray(account)) return null;
  const out = {};
  for (const key of ['subject', 'username', 'email', 'displayName']) {
    if (typeof account[key] === 'string' && account[key]) out[key] = account[key].slice(0, 512);
  }
  return out;
}
function pluginConnectionSafeRecord(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  const iso = (value) => (typeof value === 'string' ? value.slice(0, 64) : null);
  const capabilities = Array.isArray(raw.capabilities)
    ? raw.capabilities.filter((c) => c && typeof c === 'object' && typeof c.id === 'string')
      .map((c) => ({ id: c.id.slice(0, 120), title: typeof c.title === 'string' ? c.title.slice(0, 200) : '' })).slice(0, 100)
    : [];
  const record = {
    id: raw.id.slice(0, 200),
    providerId: typeof raw.providerId === 'string' ? raw.providerId : '',
    providerName: typeof raw.providerName === 'string' ? raw.providerName.slice(0, 200) : '',
    account: pluginConnectionSafeAccount(raw.account),
    identityVerified: raw.identityVerified === true,
    identityVerifiedAt: iso(raw.identityVerifiedAt),
    status: typeof raw.status === 'string' ? raw.status.slice(0, 64) : '',
    requestedScopes: pluginConnectionStringList(raw.requestedScopes).map((s) => s.slice(0, 200)),
    grantedScopes: pluginConnectionStringList(raw.grantedScopes).map((s) => s.slice(0, 200)),
    missingScopes: pluginConnectionStringList(raw.missingScopes).map((s) => s.slice(0, 200)),
    capabilities,
    usefulCapabilityCount: Number.isFinite(Number(raw.usefulCapabilityCount)) ? Number(raw.usefulCapabilityCount) : capabilities.length,
    createdAt: iso(raw.createdAt),
    updatedAt: iso(raw.updatedAt),
    connectedAt: iso(raw.connectedAt),
    credentialPresent: raw.credentialPresent === true,
    credentialExpiresAt: iso(raw.credentialExpiresAt),
    credentialState: typeof raw.credentialState === 'string' ? raw.credentialState.slice(0, 64) : null,
    lastRefreshedAt: iso(raw.lastRefreshedAt),
    needsReconnect: raw.needsReconnect === true,
    errorCode: typeof raw.errorCode === 'string' ? raw.errorCode.slice(0, 80) : null,
    disconnectedAt: iso(raw.disconnectedAt),
    isDefault: raw.isDefault === true,
  };
  if (raw.scope && typeof raw.scope === 'object' && typeof raw.scope.workspaceId === 'string') {
    record.scope = { workspaceId: raw.scope.workspaceId.slice(0, 200) };
  }
  return record;
}
function pluginConnectionSafeProvider(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.providerId !== 'string' || !raw.providerId) return null;
  const count = (value) => Math.max(0, Number.isFinite(Number(value)) ? Math.floor(Number(value)) : 0);
  return {
    providerId: raw.providerId.slice(0, 120),
    providerName: typeof raw.providerName === 'string' ? raw.providerName.slice(0, 200) : raw.providerId.slice(0, 120),
    configured: raw.configured === true,
    requestedScopes: pluginConnectionStringList(raw.requestedScopes).map((s) => s.slice(0, 200)),
    capabilities: Array.isArray(raw.capabilities)
      ? raw.capabilities.filter((c) => c && typeof c === 'object' && typeof c.id === 'string')
        .map((c) => ({ id: c.id.slice(0, 120), title: typeof c.title === 'string' ? c.title.slice(0, 200) : '' })).slice(0, 100)
      : [],
    status: typeof raw.status === 'string' ? raw.status.slice(0, 64) : 'Not connected',
    connected: raw.connected === true,
    activeConnectionCount: count(raw.activeConnectionCount),
    connectionCount: count(raw.connectionCount),
    connectedCount: count(raw.connectedCount),
    limitedCount: count(raw.limitedCount),
    reconnectRequiredCount: count(raw.reconnectRequiredCount),
    defaultConnectionId: typeof raw.defaultConnectionId === 'string' ? raw.defaultConnectionId.slice(0, 200) : null,
  };
}
function normalizePluginConnectionPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Array.isArray(raw.connections) || !Array.isArray(raw.providers)) return null;
  const vault = raw.vault && typeof raw.vault === 'object'
    ? { backend: typeof raw.vault.backend === 'string' ? raw.vault.backend : 'unknown', persistent: typeof raw.vault.persistent === 'boolean' ? raw.vault.persistent : null }
    : null;
  const persistence = raw.persistence && typeof raw.persistence === 'object'
    ? {
      metadata: typeof raw.persistence.metadata === 'string' ? raw.persistence.metadata : 'unknown',
      pendingAttempts: typeof raw.persistence.pendingAttempts === 'string' ? raw.persistence.pendingAttempts : 'unknown',
      credentials: typeof raw.persistence.credentials === 'string' ? raw.persistence.credentials : 'unknown',
    }
    : null;
  const scope = raw.scope && typeof raw.scope === 'object' && typeof raw.scope.workspaceId === 'string'
    ? { workspaceId: raw.scope.workspaceId.slice(0, 200) } : null;
  return {
    scope,
    connections: raw.connections.map(pluginConnectionSafeRecord).filter(Boolean),
    providers: raw.providers.map(pluginConnectionSafeProvider).filter(Boolean),
    vault,
    persistence,
  };
}

function pluginConnectionStatusKind(status) {
  const value = String(status || '').trim();
  if (value === 'Connected') return 'connected';
  if (value === 'Connected · Limited') return 'limited';
  if (value === 'Reconnect required') return 'reconnect';
  if (value === 'Disconnected') return 'disconnected';
  if (value === 'Not connected' || !value) return 'not-connected';
  return 'unknown';
}
function pluginConnectionAllPayload() {
  const entry = pluginConnectionCache[''];
  return entry && entry.payload ? entry.payload : null;
}
function pluginConnectionProviderSummary(providerId) {
  const id = String(providerId || '');
  if (!id) return null;
  const fromAll = (pluginConnectionAllPayload()?.providers || []).find((p) => p && p.providerId === id);
  if (fromAll) return fromAll;
  for (const key of Object.keys(pluginConnectionCache)) {
    if (!key) continue;
    const payload = pluginConnectionCache[key] && pluginConnectionCache[key].payload;
    if (!payload) continue;
    const found = (payload.providers || []).find((p) => p && p.providerId === id);
    if (found) return found;
  }
  return null;
}
function pluginConnectionHasProvider(providerId) {
  return !!pluginConnectionProviderSummary(providerId);
}
function pluginConnectionRecordsFor(providerId) {
  const id = String(providerId || '');
  const seen = new Map();
  const collect = (payload) => {
    if (!payload || !Array.isArray(payload.connections)) return;
    for (const record of payload.connections) {
      if (record && record.providerId === id && record.id) seen.set(record.id, record);
    }
  };
  collect(pluginConnectionAllPayload());
  collect(pluginConnectionCache[id] && pluginConnectionCache[id].payload);
  return [...seen.values()];
}
function pluginConnectionActiveRecords(providerId) {
  return pluginConnectionRecordsFor(providerId).filter((c) => c.status === 'Connected' || c.status === 'Connected · Limited');
}
function pluginConnectionAccountLabel(connection) {
  const account = connection && connection.account && typeof connection.account === 'object' ? connection.account : {};
  const label = account.displayName || account.username || account.email || account.subject || '';
  return String(label || 'Account');
}

// --- request helper: safe code + allow-listed message only (never raw envelopes)
async function pluginConnectionRequest(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
  let res;
  try { res = await fetch(path, { ...options, headers }); }
  catch { const error = new Error('network error'); error.code = 'operation_failed'; throw error; }
  let text = '';
  try { text = await res.text(); } catch { text = ''; }
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const envelope = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    const nested = envelope.error && typeof envelope.error === 'object' ? envelope.error : null;
    const rawCode = (nested && nested.code) || envelope.code || '';
    const error = new Error('connection request failed');
    error.code = pluginConnectionKnownCode(rawCode) || (typeof rawCode === 'string' && /^[a-z][a-z0-9_/-]{0,79}$/i.test(rawCode) ? rawCode : 'operation_failed');
    error.status = res.status;
    throw error;
  }
  return data;
}

function pluginConnectionEnsureEntry(key) {
  if (!pluginConnectionCache[key]) pluginConnectionCache[key] = { loaded: false, loading: false, error: null, code: '', payload: null, workspaceId: '' };
  return pluginConnectionCache[key];
}
function loadPluginConnections(providerId = '', { force = false } = {}) {
  const key = String(providerId || '');
  const entry = pluginConnectionEnsureEntry(key);
  const workspaceKey = state.workspaceId || '';
  if (entry.loading && pluginConnectionPromises[key] && entry.workspaceId === workspaceKey) return pluginConnectionPromises[key];
  if (entry.loaded && !force && entry.workspaceId === workspaceKey) return Promise.resolve(entry);
  entry.loading = true;
  entry.workspaceId = workspaceKey;
  const params = new URLSearchParams();
  if (state.workspaceId) params.set('workspaceId', String(state.workspaceId));
  if (key) params.set('providerId', key);
  params.set('includeDisconnected', '1');
  const path = `/api/v1/plugins/connections?${params.toString()}`;
  const promise = (async () => {
    try {
      const raw = await pluginConnectionRequest(path);
      const payload = normalizePluginConnectionPayload(raw);
      if (!payload) { const error = new Error('invalid response'); error.code = 'invalid_response'; throw error; }
      if (entry.workspaceId !== workspaceKey) return entry; // superseded by a newer workspace/request
      entry.payload = payload;
      entry.loaded = true;
      entry.error = null;
      entry.code = '';
    } catch (error) {
      if (entry.workspaceId !== workspaceKey) return entry;
      const code = error && error.code ? String(error.code) : 'operation_failed';
      entry.code = pluginConnectionKnownCode(code) || code.slice(0, 80);
      entry.error = pluginConnectionCodeMessage(pluginConnectionKnownCode(code) || 'operation_failed');
    } finally {
      if (entry.workspaceId === workspaceKey) {
        entry.loading = false;
        pluginConnectionPromises[key] = null;
        pluginConnectionsChanged();
      }
    }
    return entry;
  })();
  pluginConnectionPromises[key] = promise;
  return promise;
}
function pluginConnectionEnsureProviderDetail(providerId) {
  const id = pluginConnectionSafeProviderId(providerId);
  if (!id) return;
  if (!pluginConnectionHasProvider(id)) return;
  const entry = pluginConnectionCache[id];
  if (entry && (entry.loading || entry.loaded || entry.error)) return;
  loadPluginConnections(id).catch(() => {});
}
function pluginConnectionReplaceDetailPanel(providerId) {
  try {
    const host = $('#v3-plugin-discover-host');
    if (!host || typeof host.querySelector !== 'function') return false;
    const panel = host.querySelector('[data-plugin-connection-panel]');
    if (!panel) return false;
    const html = pluginConnectionDetailHtml(providerId);
    if (!html) return false;
    // Replace ONLY the injected accounts section. The focused Discover card,
    // search field or detail close button lives outside this node, so focus
    // stays inside #v3-view and the view-level Escape keydown handler still
    // receives the key. A full paintDiscoverHost() here would replace the
    // host's innerHTML and drop focus to <body> while a provider detail is
    // open (async connection status completing after the user opened it).
    panel.outerHTML = html;
    return true;
  } catch { return false; }
}
function pluginConnectionsChanged() {
  if (typeof state === 'undefined' || state.view !== 'plugins') return;
  if (pluginsTab === 'connections') { renderPluginsView(); return; }
  if (pluginsTab === 'discover') {
    const selectedId = discoverUi && discoverUi.selectedId ? String(discoverUi.selectedId) : '';
    if (selectedId && pluginConnectionReplaceDetailPanel(selectedId)) return;
    paintDiscoverHost();
  }
}

// --- callback return: capture BEFORE startNavigationWithRoute rewrites the URL
function pluginConnectionCaptureReturnFromLocation() {
  try {
    if (typeof location === 'undefined' || !location) return null;
    const params = new URLSearchParams(location.search || '');
    const markerRaw = params.get('pluginConnection');
    if (!markerRaw) return null;
    const marker = PLUGIN_CONNECTION_MARKERS.includes(markerRaw) ? markerRaw : 'return';
    pluginConnectionPendingReturn = {
      marker,
      providerId: pluginConnectionSafeProviderId(params.get('pluginConnectionProvider')),
      code: pluginConnectionSafeCodeValue(params.get('pluginConnectionCode')),
    };
    return pluginConnectionPendingReturn;
  } catch { return null; }
}
function pluginConnectionStripQuery() {
  try {
    if (typeof location === 'undefined' || !location || typeof history === 'undefined' || !history) return;
    const params = new URLSearchParams(location.search || '');
    let changed = false;
    for (const key of PLUGIN_CONNECTION_QUERY_KEYS) {
      if (params.has(key)) { params.delete(key); changed = true; }
    }
    if (!changed) return;
    const query = params.toString();
    history.replaceState(null, '', `${location.pathname || '/'}${query ? `?${query}` : ''}${location.hash || ''}`);
  } catch { /* URL cleanup is best effort */ }
}
function pluginConnectionProviderErrorCode(rawError) {
  const value = String(rawError || '').trim().toLowerCase();
  if (value === 'access_denied') return 'authorization_denied';
  if (value === 'server_error' || value === 'temporarily_unavailable') return 'authorization_failed';
  if (value === 'invalid_request') return 'invalid_request';
  if (value === 'invalid_scope') return 'scopes_unverified';
  return 'operation_failed';
}
// The runtime's callback HTML page links back to returnTarget.route without
// appending the outcome. When the browser sends the same-origin callback page
// as the referrer we read ONLY the provider's `error` code (mapped through an
// allow-list) — never `code`, `state` or the URL itself.
function pluginConnectionReferrerCode(expectedProviderId) {
  try {
    if (typeof document === 'undefined' || !document || typeof document.referrer !== 'string' || !document.referrer) return null;
    if (typeof location === 'undefined' || !location) return null;
    const ref = new URL(document.referrer);
    if (ref.origin !== location.origin) return null;
    const match = /^\/api\/v1\/plugins\/connections\/([^/]+)\/callback$/.exec(ref.pathname);
    if (!match) return null;
    const providerId = decodeURIComponent(match[1]);
    if (expectedProviderId && providerId !== expectedProviderId) return null;
    const rawError = ref.searchParams.get('error');
    if (!rawError) return null;
    return pluginConnectionProviderErrorCode(rawError);
  } catch { return null; }
}
function pluginConnectionConsumePendingReturn() {
  const pending = pluginConnectionPendingReturn || pluginConnectionCaptureReturnFromLocation();
  if (!pending) return null;
  pluginConnectionPendingReturn = null;
  pluginConnectionStripQuery();
  pluginConnectionUi.result = null;
  pluginConnectionUi.lastRevocation = null;
  pluginsTab = 'connections';
  return pending;
}
function pluginConnectionReadAttempt() {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(PLUGIN_CONNECTION_ATTEMPT_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}
function pluginConnectionWriteAttempt(value) {
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(PLUGIN_CONNECTION_ATTEMPT_KEY, JSON.stringify(value)); } catch { /* best effort */ }
}
function pluginConnectionClearAttempt() {
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(PLUGIN_CONNECTION_ATTEMPT_KEY); } catch { /* best effort */ }
}
function pluginConnectionAttemptSnapshot(providerId) {
  const summary = pluginConnectionProviderSummary(providerId);
  const records = pluginConnectionRecordsFor(providerId)
    .filter((c) => c.status === 'Connected' || c.status === 'Connected · Limited' || c.status === 'Reconnect required')
    .map((c) => ({ id: String(c.id || ''), status: String(c.status || ''), connectedAt: String(c.connectedAt || '') }))
    .filter((c) => c.id).slice(0, 50);
  return { providerId, startedAt: Date.now(), beforeStatus: String((summary && summary.status) || ''), records };
}
function pluginConnectionFinalizeReturn(pending) {
  const providerId = pluginConnectionSafeProviderId(pending && pending.providerId);
  const summary = providerId ? pluginConnectionProviderSummary(providerId) : null;
  const providerName = summary && summary.providerName ? String(summary.providerName) : (providerId || 'the provider');
  const statusNow = String((summary && summary.status) || '');
  const kindNow = pluginConnectionStatusKind(statusNow);
  const before = pluginConnectionReadAttempt();
  const beforeMatch = before && before.providerId === providerId ? before : null;
  const active = providerId ? pluginConnectionActiveRecords(providerId) : [];
  let gained;
  if (beforeMatch) {
    const prior = Array.isArray(beforeMatch.records) ? beforeMatch.records : [];
    gained = String(beforeMatch.beforeStatus || '') !== statusNow
      || active.some((c) => {
        const old = prior.find((x) => x && x.id === c.id);
        return !old || old.connectedAt !== String(c.connectedAt || '') || old.status !== String(c.status || '');
      });
  } else {
    gained = kindNow === 'connected' || kindNow === 'limited';
  }
  const refCode = pluginConnectionKnownCode(pending && pending.code) || pluginConnectionReferrerCode(providerId);
  let kind = 'retry';
  let code = '';
  let message;
  if (refCode === 'authorization_denied') {
    kind = 'denied'; code = refCode; message = pluginConnectionCodeMessage(refCode);
  } else if (refCode) {
    kind = 'error'; code = refCode; message = pluginConnectionCodeMessage(refCode);
  } else if (!summary) {
    kind = 'retry';
    message = 'Account status could not be reloaded, so the connection result is not confirmed. Refresh the accounts list or begin connect again.';
  } else if (gained && kindNow === 'connected') {
    kind = 'success'; message = `Account connected for ${providerName}.`;
  } else if (gained && kindNow === 'limited') {
    kind = 'limited'; message = `Account connected with limited access for ${providerName}. Some requested permissions were not granted.`;
  } else if (gained && kindNow === 'reconnect') {
    kind = 'error'; code = 'reconnect_required'; message = pluginConnectionCodeMessage('reconnect_required');
  } else if (pending && pending.marker === 'denied') {
    kind = 'denied'; message = pluginConnectionCodeMessage('authorization_denied');
  } else if (pending && pending.marker === 'error') {
    kind = 'error'; message = 'The connection was not completed. No account was connected. Begin connect to try again.';
  } else if ((pending && (pending.marker === 'connected' || pending.marker === 'limited')) && (kindNow === 'connected' || kindNow === 'limited')) {
    kind = kindNow === 'connected' ? 'success' : 'limited';
    message = kindNow === 'connected'
      ? `Account connected for ${providerName}.`
      : `Account connected with limited access for ${providerName}. Some requested permissions were not granted.`;
  } else {
    kind = 'retry';
    message = `The connection was not completed for ${providerName}. No new account is connected. Begin connect to try again.`;
  }
  pluginConnectionUi.result = { kind, code: pluginConnectionKnownCode(code), providerId, message, workspaceId: state.workspaceId || '' };
  pluginConnectionClearAttempt();
  return pluginConnectionUi.result;
}

// --- connect / disconnect / default actions
function pluginConnectionWindowId() {
  if (pluginConnectionWindowIdValue) return pluginConnectionWindowIdValue;
  let saved = null;
  try { if (typeof sessionStorage !== 'undefined') saved = sessionStorage.getItem(PLUGIN_CONNECTION_WINDOW_KEY); } catch { saved = null; }
  if (typeof saved !== 'string' || !saved || saved.length > 200) {
    let random = '';
    try { if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') random = crypto.randomUUID(); } catch { random = ''; }
    if (!random) random = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    saved = `win_${random}`.slice(0, 200);
    try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(PLUGIN_CONNECTION_WINDOW_KEY, saved); } catch { /* best effort */ }
  }
  pluginConnectionWindowIdValue = saved;
  return saved;
}
function pluginConnectionReturnRoute(providerId) {
  let base = '/v3';
  try {
    if (nav && nav.route) base = serializeRoute(nav.route, { pathname: location.pathname || '/v3' });
  } catch { base = '/v3'; }
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}pluginConnection=return&pluginConnectionProvider=${encodeURIComponent(providerId)}`;
}
function setPluginConnectionResult(kind, code, providerId, message) {
  pluginConnectionUi.result = {
    kind,
    code: pluginConnectionKnownCode(code),
    providerId: pluginConnectionSafeProviderId(providerId),
    message: String(message || ''),
    workspaceId: state.workspaceId || '',
  };
  return pluginConnectionUi.result;
}
async function beginPluginConnection(providerId) {
  const id = pluginConnectionSafeProviderId(providerId);
  if (!id || pluginConnectionUi.busy[id]) return null;
  pluginConnectionUi.busy[id] = true;
  pluginConnectionUi.result = null;
  pluginConnectionsChanged();
  try {
    const body = { returnTarget: { windowId: pluginConnectionWindowId(), route: pluginConnectionReturnRoute(id) } };
    if (state.workspaceId) body.workspaceId = state.workspaceId;
    const outcome = await pluginConnectionRequest(`/api/v1/plugins/connections/${encodeURIComponent(id)}/begin`, {
      method: 'POST', body: JSON.stringify(body),
    });
    const authorizationUrl = pluginConnectionAuthorizationUrl(outcome && outcome.authorizationUrl);
    if (!outcome || outcome.ok !== true || !authorizationUrl) {
      setPluginConnectionResult('error', 'invalid_authorization_url', id, pluginConnectionCodeMessage('invalid_authorization_url'));
      delete pluginConnectionUi.busy[id];
      pluginConnectionsChanged();
      toast(pluginConnectionCodeMessage('invalid_authorization_url'));
      return false;
    }
    const snapshot = pluginConnectionAttemptSnapshot(id);
    pluginConnectionWriteAttempt(snapshot);
    delete pluginConnectionUi.busy[id];
    pluginConnectionsChanged();
    location.assign(authorizationUrl);
    return true;
  } catch (error) {
    const code = pluginConnectionKnownCode(error && error.code) || error?.code || 'operation_failed';
    const safe = pluginConnectionKnownCode(code) || 'operation_failed';
    setPluginConnectionResult('error', safe, id, pluginConnectionCodeMessage(safe));
    delete pluginConnectionUi.busy[id];
    pluginConnectionsChanged();
    toast(pluginConnectionCodeMessage(safe));
    return false;
  }
}
async function pluginConnectionDisconnect(providerId, connectionId) {
  const id = pluginConnectionSafeProviderId(providerId);
  const cid = String(connectionId || '');
  if (!id || !cid) return false;
  if (pluginConnectionUi.busy[cid]) return false;
  const record = pluginConnectionRecordsFor(id).find((c) => c.id === cid) || null;
  const label = record ? pluginConnectionAccountLabel(record) : 'this account';
  const providerName = (record && record.providerName) || (pluginConnectionProviderSummary(id) || {}).providerName || id;
  let confirmed = false;
  try {
    confirmed = typeof confirm === 'function'
      ? confirm(`Disconnect ${label} from ${providerName}? This removes the stored credential from this device. Your account at the provider is not changed, and access may stay active until you revoke it at the provider.`)
      : false;
  } catch { confirmed = false; }
  if (!confirmed) return false;
  pluginConnectionUi.busy[cid] = true;
  pluginConnectionUi.result = null;
  pluginConnectionsChanged();
  try {
    const scope = (pluginConnectionCache[id] && pluginConnectionCache[id].payload && pluginConnectionCache[id].payload.scope)
      || (pluginConnectionAllPayload() && pluginConnectionAllPayload().scope) || null;
    const body = {};
    const workspaceId = (scope && scope.workspaceId) || state.workspaceId;
    if (workspaceId) body.workspaceId = workspaceId;
    const outcome = await pluginConnectionRequest(`/api/v1/plugins/connections/${encodeURIComponent(cid)}/disconnect`, {
      method: 'POST', body: JSON.stringify(body),
    });
    if (!outcome || outcome.ok !== true) {
      const error = new Error('disconnect failed');
      error.code = pluginConnectionKnownCode(outcome && outcome.code) || 'operation_failed';
      throw error;
    }
    const revocation = outcome.revocation && typeof outcome.revocation === 'object' ? outcome.revocation : {};
    pluginConnectionUi.lastRevocation = {
      providerId: id,
      providerName: String(revocation.providerName || providerName),
      accountLabel: label,
      workspaceId: state.workspaceId || '',
      localCredentialRemoved: outcome.localCredentialRemoved === true,
      alreadyDisconnected: outcome.alreadyDisconnected === true,
      externalRevocationRequired: revocation.externalRevocationRequired !== false,
      instructions: typeof revocation.instructions === 'string' ? revocation.instructions.slice(0, 800) : '',
      url: pluginConnectionSafeHttps(revocation.url),
    };
    setPluginConnectionResult('success', '', id, outcome.alreadyDisconnected === true
      ? 'That account was already disconnected. Review the provider revocation instructions below.'
      : 'Disconnected locally. Review the provider revocation instructions below.');
    delete pluginConnectionUi.busy[cid];
    await Promise.all([loadPluginConnections('', { force: true }), loadPluginConnections(id, { force: true })]);
    pluginConnectionsChanged();
    toast('Account disconnected locally.');
    return true;
  } catch (error) {
    const safe = pluginConnectionKnownCode(error && error.code) || 'operation_failed';
    delete pluginConnectionUi.busy[cid];
    setPluginConnectionResult('error', safe, id, pluginConnectionCodeMessage(safe));
    pluginConnectionsChanged();
    toast(pluginConnectionCodeMessage(safe));
    return false;
  }
}
async function pluginConnectionSetDefault(providerId, connectionId) {
  const id = pluginConnectionSafeProviderId(providerId);
  const cid = String(connectionId || '');
  if (!id || !cid || pluginConnectionUi.busy[cid]) return false;
  pluginConnectionUi.busy[cid] = true;
  pluginConnectionUi.result = null;
  pluginConnectionsChanged();
  try {
    const scope = (pluginConnectionCache[id] && pluginConnectionCache[id].payload && pluginConnectionCache[id].payload.scope)
      || (pluginConnectionAllPayload() && pluginConnectionAllPayload().scope) || null;
    const body = {};
    const workspaceId = (scope && scope.workspaceId) || state.workspaceId;
    if (workspaceId) body.workspaceId = workspaceId;
    const outcome = await pluginConnectionRequest(`/api/v1/plugins/connections/${encodeURIComponent(cid)}/default`, {
      method: 'POST', body: JSON.stringify(body),
    });
    if (!outcome || outcome.ok !== true) {
      const error = new Error('default failed');
      error.code = pluginConnectionKnownCode(outcome && outcome.code) || 'operation_failed';
      throw error;
    }
    delete pluginConnectionUi.busy[cid];
    setPluginConnectionResult('success', '', id, 'Default account updated.');
    await Promise.all([loadPluginConnections('', { force: true }), loadPluginConnections(id, { force: true })]);
    pluginConnectionsChanged();
    toast('Default account updated.');
    return true;
  } catch (error) {
    const safe = pluginConnectionKnownCode(error && error.code) || 'operation_failed';
    delete pluginConnectionUi.busy[cid];
    setPluginConnectionResult('error', safe, id, pluginConnectionCodeMessage(safe));
    pluginConnectionsChanged();
    toast(pluginConnectionCodeMessage(safe));
    return false;
  }
}
async function pluginConnectionRefresh(providerId) {
  const id = pluginConnectionSafeProviderId(providerId);
  if (id) await loadPluginConnections(id, { force: true });
  await loadPluginConnections('', { force: true });
  pluginConnectionsChanged();
}
function handlePluginConnectionClick(t) {
  if (!t || !t.dataset) return false;
  const action = t.dataset.pluginConnectionAction || '';
  if (!action) return false;
  const providerId = t.dataset.providerId || '';
  const connectionId = t.dataset.connectionId || '';
  if (action === 'connect') { beginPluginConnection(providerId).catch(() => {}); return true; }
  if (action === 'disconnect') { pluginConnectionDisconnect(providerId, connectionId).catch(() => {}); return true; }
  if (action === 'default') { pluginConnectionSetDefault(providerId, connectionId).catch(() => {}); return true; }
  if (action === 'refresh') { pluginConnectionRefresh(providerId).catch(() => {}); return true; }
  if (action === 'refresh-all') { loadPluginConnections('', { force: true }).catch(() => {}); return true; }
  if (action === 'dismiss-result') { pluginConnectionUi.result = null; pluginConnectionsChanged(); return true; }
  if (action === 'dismiss-revocation') { pluginConnectionUi.lastRevocation = null; pluginConnectionsChanged(); return true; }
  return false;
}

// --- markup (every value escaped; allow-listed fields only)
function pluginConnectionStatusBadgeHtml(status) {
  const kind = pluginConnectionStatusKind(status);
  return `<span class="plugin-connection-badge plugin-connection-badge--${esc(kind)}" data-plugin-connection-status-badge="${esc(kind)}">${esc(status || 'Status unavailable')}</span>`;
}
function pluginConnectionResultHtml() {
  const result = pluginConnectionUi.result;
  if (!result) return '';
  if (result.workspaceId && state.workspaceId && result.workspaceId !== state.workspaceId) return '';
  const kind = ['success', 'limited', 'denied', 'error', 'retry'].includes(result.kind) ? result.kind : 'error';
  const role = kind === 'success' || kind === 'limited' ? 'status' : 'alert';
  const providerId = pluginConnectionSafeProviderId(result.providerId);
  const retry = providerId
    ? `<button type="button" class="btn small primary" data-plugin-connection-action="connect" data-provider-id="${esc(providerId)}">${kind === 'success' || kind === 'limited' ? 'Connect another account' : 'Try again'}</button>`
    : '';
  const code = pluginConnectionKnownCode(result.code);
  return `<div class="plugin-connection-result plugin-connection-result--${esc(kind)}" role="${role}" data-plugin-connection-result="${esc(kind)}"${code ? ` data-plugin-connection-code="${esc(code)}"` : ''}>
    <p>${esc(result.message)}</p>
    <div class="row">${retry}<button type="button" class="btn small ghost" data-plugin-connection-action="dismiss-result">Dismiss</button></div>
  </div>`;
}
function pluginConnectionRevocationHtml() {
  const revocation = pluginConnectionUi.lastRevocation;
  if (!revocation) return '';
  if (revocation.workspaceId && state.workspaceId && revocation.workspaceId !== state.workspaceId) return '';
  const providerName = String(revocation.providerName || revocation.providerId || 'the provider');
  const url = pluginConnectionSafeHttps(revocation.url);
  const localLine = revocation.localCredentialRemoved
    ? `The stored credential for ${esc(revocation.accountLabel || 'this account')} was removed from this device.`
    : 'The runtime did not confirm that the local credential was removed. Check your vault before assuming it is gone.';
  const externalLine = revocation.externalRevocationRequired !== false
    ? `Disconnecting here does not revoke the app's access at ${esc(providerName)}.`
    : '';
  const instructions = revocation.instructions
    ? `<p>${esc(revocation.instructions)}</p>`
    : `<p>The runtime did not return revocation instructions. Open ${esc(providerName)} account settings and revoke this app's access manually.</p>`;
  const link = url ? `<p><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open ${esc(providerName)} revocation settings <span aria-hidden="true">↗</span></a></p>` : '';
  return `<section class="plugin-connection-revocation" role="status" aria-live="polite" data-plugin-connection-revocation data-plugin-connection-revocation-provider="${esc(String(revocation.providerId || ''))}">
    <h3>Access at ${esc(providerName)} may still be active</h3>
    <p>${localLine}</p>
    ${externalLine ? `<p>${externalLine}</p>` : ''}
    ${instructions}
    ${link}
    <div class="row"><button type="button" class="btn small ghost" data-plugin-connection-action="dismiss-revocation">Dismiss revocation instructions</button></div>
  </section>`;
}
function pluginConnectionAccountHtml(connection, provider) {
  if (!connection || typeof connection !== 'object' || !connection.id) return '';
  const id = String(connection.id);
  const providerId = String(connection.providerId || (provider && provider.providerId) || '');
  const kind = pluginConnectionStatusKind(connection.status);
  const label = pluginConnectionAccountLabel(connection);
  const account = connection.account && typeof connection.account === 'object' ? connection.account : {};
  const details = [];
  const username = typeof account.username === 'string' ? account.username : '';
  if (username && username.replace(/^@/, '') !== label) details.push(`@${username.replace(/^@/, '')}`);
  if (typeof account.email === 'string' && account.email && account.email !== label) details.push(account.email);
  if (typeof account.subject === 'string' && account.subject && account.subject !== label) details.push(`subject ${account.subject.slice(0, 80)}`);
  const missing = Array.isArray(connection.missingScopes) ? connection.missingScopes.filter((s) => typeof s === 'string').slice(0, 20) : [];
  const missingLine = kind === 'limited' && missing.length
    ? `<p class="plugin-connection-missing" data-plugin-connection-missing-scopes>Missing permissions: ${missing.map((s) => `<code>${esc(s)}</code>`).join(' ')}</p>` : '';
  const errorCode = pluginConnectionKnownCode(connection.errorCode);
  const errorLine = errorCode && kind === 'reconnect'
    ? `<p class="plugin-connection-error" role="status">${esc(pluginConnectionCodeMessage(errorCode))}</p>` : '';
  const isDefault = connection.isDefault === true || (provider && provider.defaultConnectionId === id);
  const capabilities = Array.isArray(connection.capabilities) ? connection.capabilities.length : Number(connection.usefulCapabilityCount) || 0;
  const dates = [];
  if (connection.connectedAt) dates.push(`connected ${fmtTime(connection.connectedAt)}`);
  if (kind === 'disconnected' && connection.disconnectedAt) dates.push(`disconnected ${fmtTime(connection.disconnectedAt)}`);
  if (connection.credentialExpiresAt) dates.push(`credential expires ${fmtTime(connection.credentialExpiresAt)}`);
  const busy = !!pluginConnectionUi.busy[id];
  let actions = '';
  if (kind === 'reconnect') {
    actions += `<button type="button" class="btn small primary" data-plugin-connection-action="connect" data-provider-id="${esc(providerId)}"${pluginConnectionUi.busy[providerId] ? ' disabled aria-disabled="true"' : ''}>Reconnect</button>`;
  }
  if (kind === 'connected' || kind === 'limited') {
    if (!isDefault) actions += `<button type="button" class="btn small" data-plugin-connection-action="default" data-provider-id="${esc(providerId)}" data-connection-id="${esc(id)}"${busy ? ' disabled aria-disabled="true"' : ''}>Make default</button>`;
    actions += `<button type="button" class="btn small danger" data-plugin-connection-action="disconnect" data-provider-id="${esc(providerId)}" data-connection-id="${esc(id)}"${busy ? ' disabled aria-disabled="true"' : ''}>Disconnect…</button>`;
  }
  return `<div class="plugin-connection-account" data-plugin-connection-account data-plugin-connection-id="${esc(id)}" data-plugin-connection-status="${esc(kind)}">
    <div class="plugin-connection-account-main">
      <div class="plugin-connection-account-title"><strong>${esc(label)}</strong>${pluginConnectionStatusBadgeHtml(connection.status)}${isDefault && kind !== 'disconnected' ? '<span class="badge green" data-plugin-connection-default>Default account</span>' : ''}</div>
      ${details.length ? `<p class="muted small plugin-connection-account-meta">${esc(details.join(' · '))}</p>` : ''}
      <p class="muted small">${capabilities} useful capabilit${capabilities === 1 ? 'y' : 'ies'}${dates.length ? ` · ${esc(dates.join(' · '))}` : ''}</p>
      ${missingLine}
      ${errorLine}
    </div>
    ${actions ? `<div class="plugin-connection-account-actions">${actions}</div>` : ''}
  </div>`;
}
function pluginConnectionProviderCardHtml(provider, { detail = false } = {}) {
  const id = String((provider && provider.providerId) || '');
  if (!id) return '';
  const name = String((provider && provider.providerName) || id);
  const status = String((provider && provider.status) || 'Status unavailable');
  const kind = pluginConnectionStatusKind(status);
  const configured = provider && provider.configured === true;
  const records = pluginConnectionRecordsFor(id);
  const entry = pluginConnectionCache[id] || null;
  const busy = !!pluginConnectionUi.busy[id];
  const summaryLine = `${Number(provider && provider.connectedCount) || 0} connected · ${Number(provider && provider.limitedCount) || 0} limited · ${Number(provider && provider.reconnectRequiredCount) || 0} reconnect required · ${Number(provider && provider.connectionCount) || 0} recorded`;
  const notConfigured = !configured
    ? `<p class="plugin-connection-note" data-plugin-connection-not-configured><strong>Not configured.</strong> No OAuth client ID and redirect URI are set for ${esc(name)} in this runtime. Add SHALL_PLUGIN_CONNECTION_FLOWS to enable browser authorization; no account can be connected yet.</p>`
    : '';
  const detailError = entry && entry.error
    ? `<div class="plugin-connection-error" role="alert" data-plugin-connection-load-error data-plugin-connection-code="${esc(pluginConnectionKnownCode(entry.code) || 'operation_failed')}"><p>${esc(entry.error)}</p><button type="button" class="btn small" data-plugin-connection-action="refresh" data-provider-id="${esc(id)}">Retry</button></div>`
    : '';
  const loading = !!(entry && entry.loading && !entry.loaded);
  const accounts = records.length
    ? records.map((connection) => pluginConnectionAccountHtml(connection, provider)).join('')
    : (loading ? '' : '<p class="muted small" data-plugin-connection-empty>No accounts connected for this provider yet.</p>');
  const connectLabel = kind === 'connected' || kind === 'limited' ? 'Connect another account' : 'Begin connect';
  return `<article class="plugin-connection-card" data-plugin-connection-provider="${esc(id)}" data-plugin-connection-status="${esc(kind)}">
    <header class="plugin-connection-card-head">
      <div><h3>${esc(name)}</h3><p class="muted small"><code>${esc(id)}</code> · ${configured ? 'Configured in this runtime' : 'Not configured in this runtime'}</p></div>
      ${pluginConnectionStatusBadgeHtml(status)}
    </header>
    <p class="muted small" data-plugin-connection-summary>${esc(summaryLine)}</p>
    ${notConfigured}
    ${detailError}
    ${loading ? '<p class="muted small" role="status" data-plugin-connection-loading>Loading accounts for this provider…</p>' : ''}
    <div class="plugin-connection-accounts">${accounts}</div>
    <div class="plugin-connection-card-actions">
      ${configured ? `<button type="button" class="btn small primary" data-plugin-connection-action="connect" data-provider-id="${esc(id)}"${busy ? ' disabled aria-disabled="true"' : ''}>${busy ? 'Working…' : esc(connectLabel)}</button>` : ''}
      <button type="button" class="btn small ghost" data-plugin-connection-action="refresh" data-provider-id="${esc(id)}">Refresh</button>
    </div>
  </article>`;
}
function pluginConnectionConnectedCount() {
  const payload = pluginConnectionAllPayload();
  const records = Array.isArray(payload && payload.connections) ? payload.connections : [];
  let total = records.filter((c) => c && (c.status === 'Connected' || c.status === 'Connected · Limited')).length;
  if (!total && payload && Array.isArray(payload.providers)) total = payload.providers.reduce((sum, p) => sum + (Number(p && p.activeConnectionCount) || 0), 0);
  return total;
}
function pluginConnectionsViewHtml() {
  const entry = pluginConnectionCache[''] || null;
  const payload = entry && entry.payload ? entry.payload : null;
  const providers = payload && Array.isArray(payload.providers) ? payload.providers.filter((p) => p && typeof p === 'object' && p.providerId) : [];
  const loading = !!(entry && entry.loading && !entry.loaded);
  const errorHtml = entry && entry.error
    ? `<div class="plugin-connection-error" role="alert" data-plugin-connection-load-error data-plugin-connection-code="${esc(pluginConnectionKnownCode(entry.code) || 'operation_failed')}"><p>${esc(entry.error)}</p><button type="button" class="btn small" data-plugin-connection-action="refresh-all">Retry accounts</button></div>`
    : '';
  const cards = providers.map((provider) => pluginConnectionProviderCardHtml(provider)).join('');
  const vault = payload && payload.vault && typeof payload.vault === 'object' ? payload.vault : null;
  const persistence = payload && payload.persistence && typeof payload.persistence === 'object' ? payload.persistence : null;
  const storageBits = [];
  if (vault) storageBits.push(`Credential vault: <strong>${esc(String(vault.backend || 'unknown'))}</strong> (${vault.persistent === true ? 'persistent' : vault.persistent === false ? 'not persistent' : 'persistence not reported'})`);
  if (persistence) storageBits.push(`Connection metadata: <strong>${esc(String(persistence.metadata || 'unknown'))}</strong>`);
  return `<section class="plugin-connections" data-plugin-connections-root aria-labelledby="v3-plugin-connections-title">
    <div class="plugin-connections-head">
      <div><h2 id="v3-plugin-connections-title">Connected accounts</h2><p class="muted small">Provider accounts connected through the runtime's OAuth lifecycle. Tokens stay in the credential vault and are never displayed here.</p></div>
      <button type="button" class="btn small" data-plugin-connection-action="refresh-all"${loading ? ' disabled aria-disabled="true"' : ''}>Refresh accounts</button>
    </div>
    ${pluginConnectionResultHtml()}
    ${pluginConnectionRevocationHtml()}
    ${errorHtml}
    ${loading ? '<div class="card plugins-loading" role="status">Loading connected accounts…</div>' : ''}
    ${!loading && !errorHtml && !providers.length ? '<div class="empty"><h3>No connection providers</h3><p>This runtime reports no OAuth connection providers. Configure a provider flow to connect an account.</p></div>' : ''}
    <div class="plugin-connection-cards">${cards}</div>
    ${storageBits.length ? `<p class="plugin-connections-storage muted small">${storageBits.join(' · ')}</p>` : ''}
    <p class="plugin-connections-disclaimer muted small">Disconnecting removes the local vault credential only. Access at the provider must be revoked separately — each disconnect shows the provider's revocation instructions.</p>
  </section>`;
}
function pluginConnectionDetailHtml(providerId) {
  const id = pluginConnectionSafeProviderId(providerId);
  if (!id) return '';
  const summary = pluginConnectionProviderSummary(id);
  if (!summary) return '';
  const entry = pluginConnectionCache[id] || null;
  return `<section class="plugin-connection-panel" data-plugin-connection-panel data-plugin-connection-provider="${esc(id)}" aria-labelledby="v3-plugin-connection-panel-title" aria-busy="${entry && entry.loading ? 'true' : 'false'}">
    <h3 id="v3-plugin-connection-panel-title">Connected accounts</h3>
    <p class="muted small">Account status from the runtime connection API for this workspace. Tokens are never shown.</p>
    ${pluginConnectionResultHtml()}
    ${pluginConnectionRevocationHtml()}
    ${pluginConnectionProviderCardHtml(summary, { detail: true })}
  </section>`;
}
pluginConnectionCaptureReturnFromLocation();

// --- Settings → Appearance → Logo motion (System / On / Off) ---
function logoMotionSettingsHtml() {
  if (typeof logoMotionSettingState !== 'function') return '';
  const stored = document.documentElement.getAttribute('data-logo-motion')
    || (typeof localStorage !== 'undefined' ? localStorage.getItem(LOGO_MOTION_SETTING_KEY) : null) || 'system';
  const motion = logoMotionSettingState(stored, currentLocale());
  const buttons = motion.options.map((option) => `<button type="button" class="btn ${option.selected ? 'primary' : ''}" data-logo-motion-set="${esc(option.value)}" aria-pressed="${option.selected ? 'true' : 'false'}" aria-label="${esc(option.accessibleLabel)}">${esc(option.label)}</button>`).join('');
  return `<div class="logo-motion-setting" data-logo-motion-setting><h4>${esc(motion.label)}</h4><p class="muted small">${esc(motion.description)}</p><div class="row" role="group" aria-label="${esc(motion.label)}">${buttons}</div></div>`;
}
function applyLogoMotionPreference(value) {
  if (typeof normalizeLogoMotionPreference !== 'function') return;
  const pref = normalizeLogoMotionPreference(value);
  const runtime = window.__shallLogoMotionRuntime__;
  if (runtime && typeof runtime.setPreference === 'function') runtime.setPreference(pref);
  else {
    document.documentElement.setAttribute('data-logo-motion', pref);
    try { localStorage.setItem(LOGO_MOTION_SETTING_KEY, pref); } catch { /* preference mirror only */ }
    if (typeof document.querySelectorAll === 'function') {
      for (const btn of document.querySelectorAll('[data-logo-motion-set]')) {
        btn.setAttribute('aria-pressed', btn.dataset && btn.dataset.logoMotionSet === pref ? 'true' : 'false');
      }
    }
  }
  if (state.view === 'settings') renderSettings();
}

// --- Settings → Updates & Versions (controller from updateCenter.js) ---
let updatesController = null;
let updatesRefreshPromise = null;
async function updateCenterRequest(path, { method = 'GET', body } = {}) {
  try {
    const opts = { method };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return await api(path, opts);
  } catch (error) {
    const data = error && error.data;
    let code = data && typeof data.code === 'string' ? data.code : (error && typeof error.code === 'string' ? error.code : '');
    const status = Number(error && error.status) || 0;
    const missingRoute = !code && (status === 404 || status === 405 || status === 501);
    if (missingRoute) code = 'adapter_missing';
    let message = error && error.message ? error.message : 'Update request failed';
    if (data && typeof data.error === 'string' && data.error) message = data.error;
    if (missingRoute) message = typeof explainUpdateCode === 'function' ? explainUpdateCode('adapter_missing') : 'The runtime does not expose this update operation yet.';
    const wrapped = new Error(message);
    wrapped.code = code || 'update_request_failed';
    wrapped.status = status;
    throw wrapped;
  }
}
function ensureUpdatesController() {
  if (updatesController || typeof createUpdateCenterController !== 'function') return updatesController;
  const absorbActiveTasks = (response) => {
    if (!response || typeof response !== 'object' || !Object.prototype.hasOwnProperty.call(response, 'activeTasks')) return;
    const next = Number.isInteger(response.activeTasks) && response.activeTasks >= 0 ? response.activeTasks : null;
    if (updatesController && updatesController.getState().activeTasks !== next) updatesController.setActiveTasks(next);
  };
  updatesController = createUpdateCenterController({
    adapters: {
      getStatus: async () => { const data = await updateCenterRequest('/api/v1/updates/status'); absorbActiveTasks(data); return data; },
      checkNow: async () => { const data = await updateCenterRequest('/api/v1/updates/check', { method: 'POST', body: {} }); absorbActiveTasks(data); return data; },
      previewUpdate: async (p = {}) => { const data = await updateCenterRequest('/api/v1/updates/preview', { method: 'POST', body: { candidateId: p.candidateId, activeTasks: p.activeTasks } }); absorbActiveTasks(data); return data; },
      applyUpdate: async (p = {}) => { const data = await updateCenterRequest('/api/v1/updates/apply', { method: 'POST', body: { consentToken: p.consentToken } }); absorbActiveTasks(data); return data; },
      rollbackUpdate: () => updateCenterRequest('/api/v1/updates/rollback', { method: 'POST', body: { confirm: true } }),
      setChannel: (p = {}) => updateCenterRequest('/api/v1/updates/channel', { method: 'POST', body: { channel: p.channel } }),
      getActiveTasks: async () => {
        const data = await updateCenterRequest('/api/v1/updates/status');
        absorbActiveTasks(data);
        return data && Number.isInteger(data.activeTasks) && data.activeTasks >= 0 ? data.activeTasks : null;
      },
    },
  });
  updatesController.subscribe(() => { paintUpdatesCard(); });
  return updatesController;
}
function paintUpdatesCard() {
  if (!updatesController) return;
  const mount = $('#v3-updates-mount'); if (!mount) return;
  if (!authContentAllowed()) { mount.innerHTML = ''; return; }
  mount.innerHTML = updatesController.render({ includeStyles: false, now: Date.now() });
}
function updatesSettingsHtml() {
  if (typeof createUpdateCenterController !== 'function') return '';
  const controller = ensureUpdatesController(); if (!controller) return '';
  return `<div id="v3-updates-mount" data-settings-section="updates"${settingsSearchHiddenAttr('updates')}>${controller.render({ includeStyles: false, now: Date.now() })}</div>`;
}
async function refreshUpdatesForSettings() {
  if (typeof createUpdateCenterController !== 'function') return;
  const controller = ensureUpdatesController(); if (!controller) return;
  if (updatesRefreshPromise) return updatesRefreshPromise;
  updatesRefreshPromise = (async () => {
    await controller.refresh();
    paintUpdatesCard();
  })().catch(() => {}).finally(() => { updatesRefreshPromise = null; });
  return updatesRefreshPromise;
}
function restoreUpdatesFocus(focus) {
  const mount = $('#v3-updates-mount'); if (!mount || !focus) return;
  let target = null;
  if (typeof mount.querySelectorAll === 'function') {
    target = [...mount.querySelectorAll('[data-update-action]')].find((b) => b.dataset && b.dataset.updateAction === focus.action
      && (focus.channel == null || b.dataset.channel === focus.channel)
      && (focus.candidate == null || b.dataset.candidate === focus.candidate)) || null;
  }
  if (!target || target.disabled) target = typeof mount.querySelector === 'function' ? mount.querySelector('#v3-updates-card') : null;
  if (target && typeof target.focus === 'function') target.focus();
}
function handleUpdateCenterClick(t) {
  if (!updatesController || !t || !t.dataset) return false;
  const action = t.dataset.updateAction || '';
  if (!action) return false;
  const focus = { action, channel: t.dataset.channel ?? null, candidate: t.dataset.candidate ?? null };
  let request;
  if (action === 'preview') request = updatesController.perform('preview', { candidateId: t.dataset.candidate || undefined });
  else if (action === 'channel') request = updatesController.perform('channel', { channel: t.dataset.channel });
  else if (action === 'rollback') request = updatesController.perform('rollback', { backupId: t.dataset.backupId || undefined });
  else request = updatesController.perform(action);
  Promise.resolve(request).catch((error) => toast(pluginErrorMessage(error))).then(() => restoreUpdatesFocus(focus));
  return true;
}

// --- w62 shell quick controls (data-quick-theme / data-quick-locale) ---
function quickControlThemeState() {
  if (typeof themeQuickControlState !== 'function') return null;
  const root = document.documentElement;
  let prefersDark = false;
  try { prefersDark = Boolean(matchMedia('(prefers-color-scheme: dark)').matches); } catch { prefersDark = false; }
  const locale = currentLocale();
  const current = root.dataset.theme === 'dark' ? 'dark' : 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  const base = themeQuickControlState({ preference: current, prefersDark, locale });
  const labelFor = (value) => (base.options.find((o) => o.value === value) || {}).label || value;
  const currentLabel = labelFor(current);
  const nextLabel = labelFor(next);
  // The shell quick control is an immediate light <-> dark toggle, not the
  // System -> Light -> Dark cycle. Keep the helper's option labels, override
  // the cycle copy so the accessible name describes the real next action.
  const ariaLabel = locale === 'ar'
    ? `المظهر: ${currentLabel}. التبديل إلى ${nextLabel}.`
    : `Theme: ${currentLabel}. Activate to switch to ${nextLabel}.`;
  return { ...base, next, label: currentLabel, nextLabel, ariaLabel, title: `${locale === 'ar' ? 'المظهر' : 'Theme'}: ${currentLabel}` };
}
function quickControlLanguageState() {
  if (typeof languageQuickControlState !== 'function') return null;
  const locale = currentLocale();
  return languageQuickControlState({
    preference: locale, locale,
    navigatorLanguages: (typeof navigator !== 'undefined' && Array.isArray(navigator.languages)) ? navigator.languages : [],
  });
}
function syncQuickControls() {
  if (typeof themeQuickControlState !== 'function' || typeof languageQuickControlState !== 'function') return;
  const themeState = quickControlThemeState();
  if (themeState && typeof document.querySelectorAll === 'function') {
    for (const button of document.querySelectorAll('[data-quick-theme]')) {
      if (!button || !button.dataset) continue;
      button.dataset.themeSet = themeState.next;
      button.setAttribute('aria-label', themeState.ariaLabel);
      button.setAttribute('title', themeState.title);
    }
  }
  const group = typeof document.querySelector === 'function' ? document.querySelector('#v3-quick-controls') : null;
  if (group) group.setAttribute('aria-label', currentLocale() === 'ar' ? 'المظهر واللغة' : 'Appearance and language');
  const languageState = quickControlLanguageState();
  if (languageState && typeof document.querySelectorAll === 'function') {
    for (const button of document.querySelectorAll('[data-quick-locale]')) {
      if (!button || !button.dataset) continue;
      button.dataset.localeSet = languageState.next;
      button.setAttribute('aria-label', languageState.ariaLabel);
      button.setAttribute('title', languageState.title);
      button.setAttribute('lang', languageState.language);
    }
  }
}
function activateQuickTheme(target) {
  const themeState = quickControlThemeState(); if (!themeState) return false;
  const next = themeState.next;
  applyTheme(next);
  if (state.view === 'settings') renderSettings();
  syncQuickControls();
  if (target && typeof target.focus === 'function' && document.contains && document.contains(target)) { try { target.focus(); } catch { /* best-effort */ } }
  return true;
}
function activateQuickLocale(target) {
  const languageState = quickControlLanguageState(); if (!languageState) return false;
  applyLocale(languageState.next, { persist: true });
  syncQuickControls();
  if (target && typeof target.focus === 'function' && document.contains && document.contains(target)) { try { target.focus(); } catch { /* best-effort */ } }
  return true;
}
function isQuickControlActivationKey(key) { return key === 'Enter' || key === ' ' || key === 'Spacebar'; }
function handleQuickControlKeydown(e) {
  if (!e || typeof themeQuickControlState !== 'function') return false;
  const target = e.target; if (!target || typeof target.closest !== 'function') return false;
  const themeButton = target.closest('[data-quick-theme]');
  const localeButton = themeButton ? null : target.closest('[data-quick-locale]');
  const button = themeButton || localeButton; if (!button) return false;
  if (!isQuickControlActivationKey(e.key)) return false;
  const tag = String(button.tagName || '').toUpperCase();
  if (tag === 'BUTTON' || tag === 'A') return false; // native controls fire click themselves
  e.preventDefault?.();
  if (themeButton) activateQuickTheme(button); else activateQuickLocale(button);
  return true;
}

function ensureUiStyles() {
  if (typeof pluginDiscoverCss !== 'function') return;
  const head = document.head || document.documentElement; if (!head || typeof document.createElement !== 'function') return;
  if (!$('#v3-plugin-discover-style')) {
    const style = document.createElement('style');
    style.id = 'v3-plugin-discover-style';
    style.textContent = pluginDiscoverCss();
    try { head.appendChild(style); } catch { /* head may be absent in a VM harness */ }
  }
  if (typeof UPDATE_CENTER_STYLES === 'string' && !$('#v3-update-center-style')) {
    const style = document.createElement('style');
    style.id = 'v3-update-center-style';
    style.textContent = UPDATE_CENTER_STYLES;
    try { head.appendChild(style); } catch { /* head may be absent in a VM harness */ }
  }
}
function initUiIntegrations() {
  if (typeof pluginDiscoverCss !== 'function') return;
  try { ensureUiStyles(); } catch { /* additive styles */ }
  try { ensureToolsPickerUi(); } catch { /* additive picker */ }
  try { syncToolsScope(); } catch { /* context restrictions best-effort */ }
  try { renderToolsPickerHost(); } catch { /* picker appears once tools load */ }
  try { syncQuickControls(); } catch { /* quick controls need the shell markup */ }
}
async function loadArtifacts() {
  const data = await api('/api/v1/artifacts' + projectQuery()); const items = data.artifacts || []; state.artifacts = items;
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Artifacts</h2><p>Versioned reports and outputs. History is append-only; restoring a version creates a new traceable version.</p></div><button class="btn primary" data-artifact-new>＋ New artifact</button></div>
    ${items.length ? `<div class="setting-grid">${items.map((a) => `<div class="card setting-card"><div class="row"><strong>${esc(a.title)}</strong><span class="badge neutral">${esc(a.kind)}</span></div><p style="margin-top:7px;">${esc(a.description || 'No description')}</p><div class="muted small">v${esc(a.currentVersion)} · ${a.versionCount} version${a.versionCount === 1 ? '' : 's'} · updated ${esc(fmtTime(a.updatedAt))}${a.projectId ? ' · project ' + esc(a.projectId) : ''}</div><div class="row" style="margin-top:9px;"><button class="btn small" data-artifact-open="${esc(a.id)}">Preview &amp; history</button><a class="btn small ghost" href="/api/v1/artifacts/${encodeURIComponent(a.id)}/download${projectQuery()}">Download</a></div></div>`).join('')}</div>` : '<div class="empty"><h3>No artifacts yet</h3><p>Create a report or let an authorized workflow register one. Attachments selected in chat still live with their prompt evidence.</p><button class="btn" data-artifact-new>New artifact</button></div>'}</div>`;
}
async function loadAutomations() {
  const data = await api('/api/v1/progress' + projectQuery());
  const scheduled = (data.prompts || []).filter((p) => p.scheduledFor);
  $('#v3-view').innerHTML = `<div class="view-inner"><div class="view-title-row"><div><h2>Automations</h2><p>Scheduled prompts wait in the same durable queue and run when this Mac is available.</p></div><button class="btn primary" data-view="chat">Schedule a prompt</button></div>
    ${scheduled.length ? scheduled.map((p) => `<div class="card" style="margin-bottom:8px;"><div class="row">${statusBadge(p.ownerCategory, p.status)}<strong>${esc(p.title)}</strong><span class="growth muted small">${esc(fmtTime(p.scheduledFor))}</span></div><div class="backlog-preview">${esc(p.promptText)}</div></div>`).join('') : '<div class="empty"><h3>No scheduled prompts</h3><p>In the chat composer choose “schedule for later” and pick a date and time. This is one-time scheduling on the authoritative queue; recurring automations are not claimed yet.</p><button class="btn" data-view="chat">Open chat</button></div>'}</div>`;
}

// ---------------------------------------------------------------------------
// Remote Control
// ---------------------------------------------------------------------------
async function loadRemote() {
  const data = await api('/api/v1/devices'); state.devices = data.devices || [];
  renderRemote();
}
function renderRemote() {
  const relay = localStorage.getItem('shall.v3.relay') || 'http://127.0.0.1:3100';
  const code = state.remotePair;
  const pairUrl = code ? `${relay.replace(/\/$/, '')}/pair?code=${encodeURIComponent(code.code)}` : '';
  $('#v3-view').innerHTML = `<div class="view-inner">
    <div class="view-title-row"><div><h2>Remote Control</h2><p>Your Mac remains the host. Pair a phone over a private network; remote and desktop share one runtime, queue and conversation history.</p></div></div>
    <div class="setting-grid">
      <div class="card setting-card"><h3>Enable Remote Control</h3><p>Start the private relay on your Mac. Choose a network path that costs nothing extra. No public ports are opened and inference APIs are never exposed.</p>
        <div class="form-row"><label for="v3-relay-base">Relay address seen by your phone</label><input class="input" id="v3-relay-base" value="${esc(relay)}" placeholder="http://100.x.y.z:3100" /></div>
        <div class="form-row"><label for="v3-pair-profile">Permission profile</label><select class="select" id="v3-pair-profile"><option value="operator">Operator — send prompts, queue, pause/resume, priorities</option><option value="viewer">Viewer — view progress and summaries</option><option value="reviewer">Reviewer — review changes and approve ordinary tasks</option><option value="owner">Owner — full control, subject to sensitive-action policy</option></select></div>
        <div class="row"><button class="btn" id="v3-save-relay">Save relay address</button><button class="btn primary" id="v3-new-pairing">New pairing code</button></div>
        ${code ? `<div class="pair-code" dir="ltr">${esc(code.code)}</div><div class="row"><span class="muted small">Short-lived · single-use · profile ${esc(code.permissionProfile || 'operator')} · ${esc(code.expiresInSeconds)}s</span><button class="btn small" id="v3-copy-pair">Copy pairing URL</button><button class="btn small" id="v3-open-pair">Open pair page</button></div><div class="muted small" style="margin-top:6px;overflow-wrap:anywhere;">Pair URL: <code>${esc(pairUrl)}</code></div><div class="qr-box" id="v3-qr" aria-label="Pairing QR code"><span class="muted small">Generating QR…</span></div>` : '<div class="muted small" style="margin-top:9px;">A pairing code appears here after you request one. It is never a long-lived secret.</div>'}
      </div>
      <div class="card setting-card"><h3>Private connectivity options</h3><p>Pick any approved path; the relay and device auth are provider-independent.</p>
        <ul class="lead-list"><li><strong>Local network</strong> — trusted Wi-Fi only; bind the relay to this Mac's LAN address.</li><li><strong>Private mesh</strong> — Tailscale or NetBird when your specific usage is eligible; check current terms, including commercial-use restrictions.</li><li><strong>Owner-managed overlay</strong> — compatible WireGuard/VPN infrastructure you already operate.</li><li><strong>Self-hosted</strong> — existing authorized infrastructure; nothing billable is provisioned automatically.</li></ul>
        <div class="muted small" style="margin-top:10px;">Start relay: <code>SHALL_BIND=&lt;private-ip&gt; npm --workspace @shall/remote-relay start</code>. Default runtime URL <code>http://127.0.0.1:3995</code>; override with <code>SHALL_RUNTIME_URL</code>.</div></div>
    </div>
    <div class="card" style="margin-top:10px;"><div class="row"><strong>Playable game review</strong><span class="growth"><a class="btn small" href="/game/" target="_blank" rel="noopener">Open Lantern Meadows</a></span></div><div class="muted small" style="margin-top:5px;">An authenticated remote session (viewer or higher) can open the same local three-level reference slice through the relay for review. No extra public port or unauthenticated game route is opened; this is game review, not remote engine control.</div></div>
    <div class="card" style="margin-top:10px;"><div class="row"><strong>Trusted devices</strong><span class="muted small">${state.devices.length} enrolled</span><span class="growth"><button class="btn small danger" id="v3-revoke-all-sessions">Revoke all remote sessions</button></span></div>
      <div style="margin-top:7px;">${state.devices.length ? state.devices.map((d) => `<div class="device-row"><span class="status ${d.state === 'revoked' ? 'st-cancelled' : 'st-done'}">${esc(d.state)}</span><strong>${esc(d.name)}</strong><span class="muted small">${esc(d.os || '')} ${esc(d.arch || '')} · last seen ${esc(fmtTime(d.last_heartbeat_at))}</span><span class="growth"><button class="btn small" data-revoke-device="${esc(d.id)}" ${d.state === 'revoked' ? 'disabled' : ''}>Revoke</button></span></div>`).join('') : '<div class="muted small">No trusted devices enrolled yet.</div>'}</div></div>
    <div class="muted small" style="margin:12px 2px;">Security: per-device binding, HttpOnly session cookies for browsers, optional Ed25519 request signatures for Node agents, profile enforcement, revocation, audit trail and emergency revoke-all. The Mac must be powered on and connected to execute local work; offline state is shown honestly.</div></div>`;
}
async function createPairingCode() {
  const profile = $('#v3-pair-profile')?.value || 'operator';
  const relayBase = $('#v3-relay-base')?.value.trim(); if (relayBase) localStorage.setItem('shall.v3.relay', relayBase);
  try {
    const data = await post('/api/v1/devices/pairing', { label: 'Mobile remote', permissionProfile: profile });
    state.remotePair = { code: data.code, expiresInSeconds: data.expiresInSeconds, permissionProfile: data.permissionProfile || profile };
    renderRemote(); toast('Pairing code created — it expires in 15 minutes and can be used once.');
    const base = (relayBase || localStorage.getItem('shall.v3.relay') || '').replace(/\/$/, '');
    if (base) renderPairQr(`${base}/pair?code=${encodeURIComponent(data.code)}`);
  } catch (error) { toast(error.message); }
}
async function renderPairQr(url) {
  const el = $('#v3-qr'); if (!el) return;
  try {
    const data = await post('/api/v1/remote/qr', { text: url });
    const img = document.createElement('img'); img.alt = 'QR code to open the Short-lived Shall pairing page'; img.width = 220; img.height = 220;
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(data.svg);
    el.innerHTML = ''; el.appendChild(img);
    const caption = document.createElement('div'); caption.className = 'muted small'; caption.textContent = 'Scan with your phone camera to open the short-lived pairing page.';
    el.appendChild(caption);
  } catch { el.innerHTML = '<span class="muted small">QR unavailable — use the code or URL above.</span>'; }
}

// ---------------------------------------------------------------------------
// V4 governance views: objectives, verification and traceability
// ---------------------------------------------------------------------------
async function loadObjectives() {
  const data = await api('/api/v1/objectives' + projectQuery());
  const items = data.objectives || [];
  const cards = items.length ? items.map((o) => `<div class="card setting-card">
      <div class="row"><span class="status st-${o.status === 'completed' ? 'done' : o.status === 'blocked' ? 'blocked' : o.status === 'active' ? 'in_progress' : 'pending'}">${esc(o.status)}</span><strong>${esc(o.title)}</strong></div>
      <p style="margin-top:8px;">${esc(o.businessJustification || 'No business justification recorded')}</p>
      <div class="muted small"><strong>Scope:</strong> ${esc(o.scope || 'Not specified')}</div>
      <div class="muted small"><strong>Exclusions:</strong> ${esc(o.exclusions || 'None recorded')}</div>
      <div class="muted small" style="margin-top:5px;"><strong>Success criteria:</strong> ${(o.successCriteria || []).map((x) => `<span class="badge neutral">${esc(x)}</span>`).join(' ') || 'None recorded'}</div>
      <div class="muted small" style="margin-top:6px;">${o.milestones.length ? o.milestones.map((m) => `<span class="badge ${m.status === 'done' ? 'green' : m.status === 'blocked' ? 'red' : 'neutral'}">${esc(m.title)} · ${esc(m.status)}</span>`).join(' ') : 'No milestones yet'}</div>
      ${o.deadline || o.budget ? `<div class="muted small" style="margin-top:6px;">${o.deadline ? `Deadline ${esc(o.deadline)}` : ''}${o.budget ? ` · Budget ${esc(o.budget)}` : ''}</div>` : ''}
    </div>`).join('') : '<div class="empty"><h3>No strategic objectives yet</h3><p>Create a measurable objective with explicit scope, exclusions and success criteria. Autonomous decomposition is not claimed yet; this register is the foundation.</p></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Objectives</h2><p>Strategic objectives with explicit scope, exclusions, success criteria and evidence-gated milestones.</p></div><button class="btn primary" data-objective-new>＋ New objective</button></div><div class="setting-grid">${cards}</div></div>`;
}
function openObjectiveModal() {
  openModal(`<h2 id="v3-modal-title">New strategic objective</h2><p>State the outcome and boundaries explicitly. AI suggestions are not silently added to scope.</p>
    <div class="form-row"><label for="obj-title">Objective</label><input class="input" id="obj-title" placeholder="Commercial launch readiness" maxlength="240" /></div>
    <div class="form-row"><label for="obj-just">Business justification</label><input class="input" id="obj-just" placeholder="Why this matters" /></div>
    <div class="form-row"><label for="obj-scope">Scope</label><input class="input" id="obj-scope" placeholder="Authorized scope" /></div>
    <div class="form-row"><label for="obj-exclusions">Explicit exclusions</label><input class="input" id="obj-exclusions" placeholder="Out of scope" /></div>
    <div class="form-row"><label for="obj-criteria">Success criteria (one per line)</label><textarea class="input" id="obj-criteria" rows="3"></textarea></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="obj-budget">Budget</label><input class="input" id="obj-budget" placeholder="$0 additional" /></div><div class="form-row" style="flex:1;"><label for="obj-deadline">Deadline</label><input class="input" id="obj-deadline" type="date" /></div></div>
    <div class="form-actions"><button class="btn" id="obj-cancel">Cancel</button><button class="btn primary" id="obj-save">Create objective</button></div>`);
  $('#obj-cancel').onclick = closeModal;
  $('#obj-save').onclick = async () => {
    if (!state.projectId) { toast('Select an explicit project first.'); return; }
    const body = {
      projectId: state.projectId, title: $('#obj-title').value.trim(), businessJustification: $('#obj-just').value.trim() || null,
      scope: $('#obj-scope').value.trim() || null, exclusions: $('#obj-exclusions').value.trim() || null,
      successCriteria: $('#obj-criteria').value.split('\n').map((s) => s.trim()).filter(Boolean),
      budget: $('#obj-budget').value.trim() || null, deadline: $('#obj-deadline').value || null,
    };
    try { await post('/api/v1/objectives', body); closeModal(); await loadObjectives(); toast('Objective created in draft.'); }
    catch (error) { toast(error.message); }
  };
  $('#obj-title').focus();
}
async function loadVerify() {
  if (!state.projectId) { $('#v3-view').innerHTML = '<div class="view-inner"><div class="empty"><h3>Select a project</h3><p>Verification readiness is always project-scoped.</p></div></div>'; return; }
  const [readiness, runsData] = await Promise.all([
    api('/api/v1/verification/readiness?projectId=' + encodeURIComponent(state.projectId)),
    api('/api/v1/verification/runs?projectId=' + encodeURIComponent(state.projectId)),
  ]);
  const m = readiness.metrics;
  const runs = (runsData.runs || []).map((r) => `<div class="card" style="margin-bottom:8px;"><div class="row"><span class="status st-${r.status === 'completed' ? 'done' : 'pending'}">${esc(r.status)}</span><strong>${esc(r.title)}</strong><span class="growth muted small">reviewer ${esc(r.reviewer || 'not assigned')} · independence ${r.independenceConfirmed ? 'confirmed' : 'not confirmed'}</span></div>${r.findings.map((f) => `<div class="criterion" style="margin-top:7px;"><div class="criterion-main"><div class="criterion-title">${esc(f.title)}</div><div class="criterion-evidence">${esc(f.reproducibleEvidence)}</div></div><span class="badge ${f.status === 'verified' ? 'green' : f.status === 'fixed' ? 'blue' : 'orange'}">${esc(f.status)}</span></div>`).join('') || '<div class="muted small" style="margin-top:6px;">No findings recorded.</div>'}</div>`).join('');
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Verify Everything</h2><p>Boolean readiness from named evidence — no arbitrary percentage score.</p></div><button class="btn primary" data-verify-new>＋ New verification run</button></div>
    <div class="setting-grid">
      <div class="card"><div class="row"><span class="status st-${readiness.ready ? 'done' : 'blocked'}">${readiness.ready ? 'Ready by recorded facts' : 'Not ready'}</span></div><div class="muted small" style="margin-top:8px;">${readiness.reasons.length ? readiness.reasons.map((x) => `<div>• ${esc(x)}</div>`).join('') : 'No blocking reasons recorded.'}</div></div>
      <div class="card"><div class="muted small">Verification runs</div><strong style="font-size:20px;">${m.runsCompleted} / ${m.runsTotal} completed</strong><div class="muted small">Findings: ${m.findingsVerified} verified · ${m.findingsOpen} open · ${m.findingsAwaitingVerification} awaiting verification</div></div>
      <div class="card"><div class="muted small">Acceptance criteria</div><strong style="font-size:20px;">${m.acceptanceCriteria.verified ?? 0} verified</strong><div class="muted small">pending ${m.acceptanceCriteria.pending ?? 0} · failed ${m.acceptanceCriteria.failed ?? 0} · blocked ${m.acceptanceCriteria.blocked ?? 0}</div></div>
    </div>
    <div style="margin-top:12px;"><div class="section-heading muted small" style="margin:0 0 7px;">Verification runs</div>${runs || '<div class="empty"><h3>No verification runs yet</h3><p>Start an independent verification run for this project. Completion requires a reviewer, explicit independence and all findings verified or accepted risk.</p></div>'}</div>
    <div class="muted small" style="margin-top:9px;">${esc(readiness.evidencePolicy)}</div></div>`;
}
function openVerificationModal() {
  openModal(`<h2 id="v3-modal-title">New verification run</h2><p>Record the reviewer and independence decision. An implementation agent cannot certify its own critical work as independently verified.</p>
    <div class="form-row"><label for="verify-title">Verification title</label><input class="input" id="verify-title" placeholder="Independent QA of release candidate" maxlength="240" /></div>
    <div class="form-row"><label for="verify-reviewer">Reviewer</label><input class="input" id="verify-reviewer" placeholder="independent-reviewer" maxlength="160" /></div>
    <div class="form-row"><label for="verify-scope">Scope</label><input class="input" id="verify-scope" placeholder="What will be independently checked?" /></div>
    <div class="form-actions"><button class="btn" id="verify-cancel">Cancel</button><button class="btn primary" id="verify-save">Create run</button></div>`);
  $('#verify-cancel').onclick = closeModal;
  $('#verify-save').onclick = async () => {
    if (!state.projectId) { toast('Select a project first.'); return; }
    const body = { projectId: state.projectId, title: $('#verify-title').value.trim(), reviewer: $('#verify-reviewer').value.trim() || null, scope: $('#verify-scope').value.trim() || null };
    try { await post('/api/v1/verification/runs', body); closeModal(); await loadVerify(); toast('Verification run opened.'); } catch (error) { toast(error.message); }
  };
  $('#verify-title').focus();
}
async function loadTraceability() {
  const data = await api('/api/v1/traceability' + projectQuery());
  const rows = (data.rows || []).map((r) => `<tr><td><code>${esc(r.requirementKey)}</code></td><td>${esc(r.promptTitle || r.promptId)}</td><td>${esc(r.wording)}</td><td><span class="badge ${r.status === 'verified' ? 'green' : r.status === 'implemented' ? 'blue' : r.status === 'blocked' ? 'red' : 'neutral'}">${esc(r.status)}</span></td><td>${esc(r.assignedAgent || '—')}</td><td>${(r.tests || []).length}</td><td>${esc(r.verifiedBy || '—')}</td></tr>`).join('');
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Traceability</h2><p>Original prompt requirements linked to implementation tests, files and evidence.</p></div></div>
    <div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr));">
      <div class="card"><div class="muted small">Requirements</div><strong style="font-size:20px;">${data.counts.total}</strong></div>
      <div class="card"><div class="muted small">Verified</div><strong style="font-size:20px;">${data.counts.verified}</strong></div>
      <div class="card"><div class="muted small">Unverified</div><strong style="font-size:20px;">${data.unverified.length}</strong></div>
      <div class="card"><div class="muted small">Missing tests</div><strong style="font-size:20px;">${data.missingTests.length}</strong></div>
    </div>
    ${rows ? `<div class="card" role="region" aria-label="Requirements traceability table" tabindex="0" style="margin-top:10px;overflow-x:auto;"><table class="cmp"><thead><tr><th>Key</th><th>Prompt</th><th>Requirement</th><th>Status</th><th>Agent</th><th>Tests</th><th>Verified by</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty"><h3>No traced requirements yet</h3><p>Attach an explicit requirements list when submitting a prompt to start the matrix.</p></div>'}</div>`;
}

function proactivePolicyRunLineHtml(r) {
  if (!r) return '';
  const counts = r.counts || {};
  return `<div class="small" style="margin-top:4px;"><span class="badge ${r.status === 'completed' ? 'green' : r.status === 'failed' ? 'red' : 'orange'}">${esc(r.status || 'unknown')}</span> <span class="badge neutral">${r.dryRun ? 'dry run' : 'recorded'}</span> <code>${esc(r.runId || '—')}</code> · examined ${esc(counts.examined ?? 0)} · delivered ${esc(counts.delivered ?? 0)} · previewed ${esc(counts.previewed ?? 0)} · skipped ${esc(counts.skipped ?? 0)} · failed ${esc(counts.failed ?? 0)}${r.finishedAt ? ' · ' + esc(fmtTime(r.finishedAt)) : ''}${r.error ? ' · ' + esc(r.error) : ''}</div>`;
}
function proactivePolicyAuditHtml(status, deliveriesData) {
  if (!status) return '<div class="card" style="margin-bottom:9px;"><strong>Owner-authorized policy delivery</strong><div class="muted small" style="margin-top:4px;">Policy audit status is unavailable on this runtime.</div></div>';
  const totals = status.totals || {};
  const recent = (deliveriesData?.deliveries || status.recentDeliveries || []).slice(0, 12);
  const runs = (status.recentRuns || []).slice(0, 5);
  const deliveryCards = recent.length ? recent.map((d) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title"><span class="badge ${d.outcome === 'delivered' ? 'green' : 'red'}">${esc(d.outcome || 'unknown')}</span> <span class="badge neutral">${esc(d.policy || '—')}</span> <span class="badge neutral">${esc(d.channel || '—')}</span> ${esc(d.title || d.findingId || '—')}</div><div class="criterion-evidence">${esc(d.reasonCode || '—')}${d.reason ? ' · ' + esc(d.reason) : ''}${d.projectId ? ' · project ' + esc(d.projectId) : ''}${d.notificationId ? ' · notification ' + esc(d.notificationId) : ''}${d.actionItemId ? ' · action ' + esc(d.actionItemId) : ''}${d.error ? ' · error ' + esc(d.error) : ''}${d.deliveredAt || d.failedAt ? ' · ' + esc(fmtTime(d.deliveredAt || d.failedAt)) : ''}</div></div></div>`).join('') : '<div class="muted small">No policy deliveries audited.</div>';
  return `<div class="card" style="margin-bottom:9px;"><div class="row"><strong>Owner-authorized policy delivery</strong><span class="badge neutral">manual trigger</span><span class="badge green">delivered ${esc(totals.delivered ?? 0)}</span><span class="badge neutral">notifications ${esc(totals.notifications ?? 0)}</span><span class="badge neutral">actions ${esc(totals.actions ?? 0)}</span><span class="badge ${totals.failed ? 'red' : 'neutral'}">failed ${esc(totals.failed ?? 0)}</span></div>
    ${status.lastRun ? proactivePolicyRunLineHtml(status.lastRun) : '<div class="muted small" style="margin-top:4px;">No policy run recorded yet. Delivery requires an explicit owner authorization.</div>'}
    ${runs.length ? `<details style="margin-top:6px;"><summary class="small muted">Recent policy runs (${runs.length})</summary>${runs.map(proactivePolicyRunLineHtml).join('')}</details>` : ''}
    <details style="margin-top:6px;"><summary class="small muted">Recent policy deliveries (${recent.length})</summary>${deliveryCards}</details>
    <div class="muted small" style="margin-top:6px;">Runner-wide audit. Runs initiated from this view are project-scoped; no automatic remediation, backlog work item, queued prompt, code change or external delivery is performed.</div></div>`;
}
function proactivePolicyResultHtml(r) {
  const counts = r.counts || {};
  const decisions = Array.isArray(r.decisions) ? r.decisions : [];
  const rows = decisions.map((d) => `<tr><td>${esc(d.title || d.findingId || '—')}</td><td>${esc(d.policy || '—')}</td><td>${esc(d.channel || '—')}</td><td><span class="badge ${d.outcome === 'delivered' ? 'green' : d.outcome === 'failed' ? 'red' : d.outcome === 'preview' ? 'blue' : 'neutral'}">${esc(d.outcome || '—')}</span></td><td>${esc(d.reasonCode || '—')}${d.reason ? '<div class="muted small">' + esc(d.reason) + '</div>' : ''}${d.error ? '<div class="muted small">' + esc(d.error) + '</div>' : ''}</td><td>${esc(d.notificationId || d.actionItemId || '—')}</td></tr>`).join('');
  return `<div class="card" style="margin-top:10px;"><div class="row"><span class="badge ${r.status === 'completed' ? 'green' : r.status === 'failed' ? 'red' : 'orange'}">${esc(r.status || 'unknown')}</span><span class="badge ${r.dryRun ? 'blue' : 'neutral'}">${r.dryRun ? 'dry run — nothing written' : 'recorded run'}</span><code>${esc(r.runId || '—')}</code></div>
    <div class="muted small" style="margin-top:5px;">examined ${esc(counts.examined ?? 0)} · delivered ${esc(counts.delivered ?? 0)} · notifications ${esc(counts.notifications ?? 0)} · actions ${esc(counts.actions ?? 0)} · skipped ${esc(counts.skipped ?? 0)} · failed ${esc(counts.failed ?? 0)} · already delivered ${esc(counts.alreadyDelivered ?? 0)} · previewed ${esc(counts.previewed ?? 0)}</div>
    ${decisions.length ? `<details style="margin-top:7px;"><summary class="small muted">Decisions (${decisions.length})</summary><div style="overflow-x:auto;"><table class="cmp"><thead><tr><th>Finding</th><th>Policy</th><th>Channel</th><th>Outcome</th><th>Reason</th><th>Record id</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : '<div class="muted small" style="margin-top:6px;">No decisions were returned.</div>'}
    ${r.error ? `<div class="small" style="margin-top:5px;color:var(--red);">${esc(r.error)}</div>` : ''}</div>`;
}
function collectProactivePolicyBody(dryRun) {
  const authorizedPolicies = ['notify', 'recommend', 'create_backlog'].filter((policy) => $(`#proactive-policy-${policy.replace(/_/g, '-')}`)?.checked);
  if (!authorizedPolicies.length) throw new Error('Select at least one explicitly authorized policy.');
  const maxRaw = $('#proactive-policy-max-deliveries')?.value.trim() || '';
  const maxDeliveries = Number(maxRaw);
  if (!Number.isInteger(maxDeliveries) || maxDeliveries < 0 || maxDeliveries > 100) throw new Error('Max deliveries must be an integer from 0 to 100.');
  const minSeverity = $('#proactive-policy-min-severity')?.value || 'low';
  if (!['low', 'medium', 'high', 'critical'].includes(minSeverity)) throw new Error('Invalid minimum severity.');
  const maxAgeRaw = $('#proactive-policy-max-age-days')?.value.trim() || '';
  let maxAgeDays = null;
  if (maxAgeRaw) { maxAgeDays = Number(maxAgeRaw); if (!Number.isInteger(maxAgeDays) || maxAgeDays < 1 || maxAgeDays > 365) throw new Error('Max age days must be blank or an integer from 1 to 365.'); }
  if (!state.projectId) throw new Error('Select an explicit project first.');
  return { projectId: state.projectId, authorizedPolicies, limits: { maxDeliveries, minSeverity, maxAgeDays }, dryRun: Boolean(dryRun), trigger: 'manual', actor: 'owner' };
}
async function runProactivePolicy(dryRun) {
  const resultEl = $('#proactive-policy-result');
  try {
    const body = collectProactivePolicyBody(dryRun);
    const r = await post('/api/v1/intelligence/policies/run', body);
    if (resultEl) resultEl.innerHTML = proactivePolicyResultHtml(r);
    const counts = r.counts || {};
    toast(`${r.dryRun ? 'Policy dry run' : 'Policy run'}: ${counts.delivered ?? 0} delivered, ${counts.previewed ?? 0} previewed, ${counts.skipped ?? 0} skipped, ${counts.failed ?? 0} failed.`);
    if (!r.dryRun) await loadIntelligence();
  } catch (error) {
    if (resultEl) resultEl.innerHTML = `<div class="card" style="margin-top:10px;"><span class="badge red">Policy action blocked</span> <span class="small">${esc(error.message)}</span></div>`;
    toast(error.message);
  }
}
function openProactiveOsNotifyModal(findingId) {
  openModal(`<h2 id="v3-modal-title">Desktop notification</h2><p>Send a local macOS notification for this active proactive finding. Dry-run preview does not call osascript. No network or external provider; notification only — no remediation.</p>
    <label class="small"><input type="checkbox" id="pon-dry" checked /> Dry-run preview (no desktop notification)</label>
    <div id="pon-result" role="region" aria-live="polite" style="margin-top:8px;"></div>
    <div class="form-actions"><button class="btn" id="pon-close">Close</button><button class="btn primary" id="pon-send">Send desktop notification…</button></div>`);
  $('#pon-close').onclick = closeModal;
  $('#pon-send').onclick = async () => {
    const dryRun = $('#pon-dry')?.checked === true;
    if (!dryRun && !confirm('Send a local macOS desktop notification for this proactive finding?')) return;
    try { const r = await post(`/api/v1/intelligence/findings/${encodeURIComponent(findingId)}/os-notify`, { dryRun }); const box = $('#pon-result'); if (box) box.innerHTML = `<pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:26vh;overflow:auto;">${esc(JSON.stringify(r, null, 2))}</pre>`; if (r.delivered) toast('Desktop notification sent.'); else if (r.dryRun) toast('Dry-run preview prepared — no desktop notification sent.'); else if (r.skipped) toast('Already notified — skipped.'); } catch (error) { toast(error.message); }
  };
}
async function openProactiveWebhookModal(findingId) {
  let caps = { configuredOrigins: [] };
  try { caps = await api('/api/v1/intelligence/webhook/capabilities'); } catch { /* fall back to explicit empty allowlist message */ }
  const origins = Array.isArray(caps.configuredOrigins) ? caps.configuredOrigins : [];
  openModal(`<h2 id="v3-modal-title">Webhook notification</h2><p>Send this active finding only to an owner-allowlisted origin configured on the server (<code>SHALL_PROACTIVE_WEBHOOK_ORIGINS</code>). Dry-run preview sends nothing. This is notification only — no remediation and no arbitrary URL fetch.</p>
    <div class="muted small" style="margin-bottom:6px;">${origins.length ? 'Owner-allowlisted origins: ' + origins.map((o) => `<code>${esc(o)}</code>`).join(', ') : 'No origins are allowlisted yet — set SHALL_PROACTIVE_WEBHOOK_ORIGINS on the runtime before sending.'}</div>
    <div class="form-row"><label for="pw-url">Owner-allowlisted destination URL</label><input class="input" id="pw-url" placeholder="https://approved.example.invalid/hook" /></div>
    <label class="small"><input type="checkbox" id="pw-dry" checked /> Dry-run preview (no network)</label>
    <div id="pw-result" role="region" aria-live="polite" style="margin-top:8px;"></div>
    <div class="form-actions"><button class="btn" id="pw-close">Close</button><button class="btn primary" id="pw-send">Send webhook…</button></div>`);
  $('#pw-close').onclick = closeModal;
  $('#pw-send').onclick = async () => {
    const url = $('#pw-url')?.value.trim() || ''; const dryRun = $('#pw-dry')?.checked === true;
    if (!url) { toast('Enter an allowlisted destination URL.'); return; }
    if (!dryRun && !confirm('Send an external webhook notification for this proactive finding to the allowlisted destination?')) return;
    try { const r = await post(`/api/v1/intelligence/findings/${encodeURIComponent(findingId)}/webhook`, { url, dryRun }); const box = $('#pw-result'); if (box) box.innerHTML = `<pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:26vh;overflow:auto;">${esc(JSON.stringify(r, null, 2))}</pre>`; if (r.delivered) toast('Webhook notification delivered.'); else if (r.dryRun) toast('Dry-run preview prepared — nothing sent.'); else if (r.skipped) toast('Already delivered — skipped.'); } catch (error) { toast(error.message); }
  };
}
function openProactivePolicyModal() {
  if (!state.projectId) { toast('Select an explicit project first for policy delivery.'); return; }
  const project = state.projects.find((p) => p.id === state.projectId);
  openWideModal(`<h2 id="v3-modal-title">Owner-authorized policy delivery</h2>
    <p>Manual, project-scoped delivery only. Choose the policies you explicitly authorize for this run. Nothing runs from a scan or in the background; no automatic remediation, backlog work item, queued prompt or code change is performed.</p>
    <div class="card"><strong>Project scope:</strong> ${esc(project?.name || state.projectId)} · trigger <code>manual</code> · actor <code>owner</code></div>
    <div class="card" style="margin-top:8px;"><strong>Authorized policies</strong><div class="muted small" style="margin-top:3px;">Only these explicit channels can be used. Remediation options are never offered.</div>
      <label class="small" style="display:block;margin-top:6px;"><input type="checkbox" id="proactive-policy-notify" /> notify — in-app notification</label>
      <label class="small" style="display:block;margin-top:4px;"><input type="checkbox" id="proactive-policy-recommend" /> recommend — in-app notification with the recorded recommendation</label>
      <label class="small" style="display:block;margin-top:4px;"><input type="checkbox" id="proactive-policy-create-backlog" /> create_backlog — linked Action Required review item</label>
    </div>
    <div class="setting-grid" style="margin-top:8px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));">
      <div class="form-row"><label for="proactive-policy-max-deliveries">Max deliveries (0–100)</label><input class="input" id="proactive-policy-max-deliveries" type="number" min="0" max="100" step="1" value="10" /></div>
      <div class="form-row"><label for="proactive-policy-min-severity">Minimum severity</label><select class="select" id="proactive-policy-min-severity"><option value="low">low</option><option value="medium">medium</option><option value="high">high</option><option value="critical">critical</option></select></div>
      <div class="form-row"><label for="proactive-policy-max-age-days">Max age days (optional, 1–365)</label><input class="input" id="proactive-policy-max-age-days" type="number" min="1" max="365" step="1" placeholder="any age" /></div>
    </div>
    <div class="muted small">A dry run applies the same gates and budget but writes no notification, action item or audit row. Already-delivered channels are deduplicated.</div>
    <div id="proactive-policy-result" role="region" aria-live="polite"></div>
    <div class="form-actions"><button class="btn" id="proactive-policy-close">Close</button><button class="btn" id="proactive-policy-dry-run">Dry run preview</button><button class="btn primary" id="proactive-policy-run">Run policy delivery</button></div>`);
  $('#proactive-policy-close').onclick = closeModal;
  $('#proactive-policy-dry-run').onclick = () => runProactivePolicy(true);
  $('#proactive-policy-run').onclick = () => runProactivePolicy(false);
}
async function loadIntelligence() {
  const ar = currentLocale() === 'ar'; const L = (en, arText) => (ar ? arText : en);
  const severityAr = { critical: 'حرج', high: 'مرتفع', medium: 'متوسط', low: 'منخفض' };
  const findingStatusAr = { open: 'مفتوح', acknowledged: 'مُقر', snoozed: 'مؤجل', resolved: 'محلول', dismissed: 'مرفوض' };
  const actionStatusAr = { open: 'مفتوح', resolved: 'محلول', rejected: 'مرفوض', deferred: 'مؤجل', expired: 'منتهي', created: 'مُنشأ' };
  const runStatusAr = { completed: 'مكتمل', failed: 'فاشل' }; const triggerAr = { scheduled: 'تلقائي', manual: 'يدوي' };
  const statusText = (s) => (ar ? (findingStatusAr[s] ?? s) : s); const actionStatusText = (s) => (ar ? (actionStatusAr[s] ?? s) : s); const runStatusText = (s) => (ar ? (runStatusAr[s] ?? s) : s);
  const [data, scan, policyStatus, policyDeliveriesData] = await Promise.all([
    api('/api/v1/intelligence/findings' + projectQuery({ status: 'all' })),
    api('/api/v1/intelligence/scan/status').catch(() => null),
    api('/api/v1/intelligence/policies/status').catch(() => null),
    api('/api/v1/intelligence/policies/deliveries?limit=20').catch(() => null),
  ]);
  const findings = data.findings || [];
  const active = findings.filter((f) => ['open','acknowledged','snoozed'].includes(f.status));
  const cards = active.length ? active.map((f) => `<div class="card" style="margin-bottom:9px;">
      <div class="row"><span class="badge ${f.severity === 'critical' || f.severity === 'high' ? 'red' : f.severity === 'medium' ? 'orange' : 'neutral'}">${esc(ar ? (severityAr[f.severity] ?? f.severity) : f.severity)}</span><span class="badge neutral">${esc(f.category)}</span><strong>${esc(f.title)}</strong><span class="growth badge neutral">${esc(statusText(f.status))}</span></div>
      <p style="margin:7px 0 5px;color:var(--muted);font-size:12.5px;">${esc(f.summary || '')}</p>
      <div class="muted small"><strong>${L('Technical impact:', 'الأثر التقني:')}</strong> ${esc(f.technicalImpact || '—')} · <strong>${L('Business impact:', 'أثر العمل:')}</strong> ${esc(f.businessImpact || '—')}</div>
      <div class="muted small" style="margin-top:4px;"><strong>${L('Recommended response:', 'الاستجابة الموصى بها:')}</strong> ${esc(f.recommendedResponse || '—')}</div>
      <details style="margin-top:7px;"><summary class="small muted">${L('Evidence', 'الدليل')} (${f.evidence.length}) · ${L('detected', 'اكتُشف')} ${esc(fmtTime(f.firstDetectedAt))} · ${L('confidence', 'الثقة')} ${esc(f.confidence)}</summary><pre style="white-space:pre-wrap;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;font-size:11px;overflow:auto;">${esc(JSON.stringify(f.evidence, null, 2))}</pre></details>
      <div class="row" style="margin-top:9px;">
        <label class="small muted">${L('Policy', 'السياسة')} <select class="plain-select" data-proactive-policy-id="${esc(f.id)}">${['observe','notify','recommend','create_backlog','auto_remediate','remediate_and_verify'].map((p) => `<option value="${p}" ${f.responsePolicy === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
        <button class="btn small" data-proactive-action="acknowledge" data-proactive-id="${esc(f.id)}">${L('Acknowledge', 'إقرار')}</button>
        <button class="btn small ghost" data-proactive-action="snooze" data-proactive-id="${esc(f.id)}">${L('Snooze 24h', 'تأجيل 24 ساعة')}</button>
        <button class="btn small ghost" data-proactive-action="dismiss" data-proactive-id="${esc(f.id)}">${L('Dismiss', 'رفض')}</button>
        <button class="btn small ghost" data-proactive-webhook="${esc(f.id)}">${L('Webhook…', 'ويب هوك…')}</button>
        <button class="btn small ghost" data-proactive-os-notify="${esc(f.id)}">${L('Notify desktop…', 'إشعار سطح المكتب…')}</button>
        <button class="btn small primary" data-proactive-action="resolve" data-proactive-id="${esc(f.id)}">${L('Resolve…', 'حل…')}</button>
        ${f.actionItemId ? `${f.actionItem ? `<span class="badge ${f.actionItem.status === 'open' ? 'orange' : 'neutral'}">${L('action', 'إجراء')} ${esc(actionStatusText(f.actionItem.status))}</span>` : `<span class="badge neutral">${L('action created', 'تم إنشاء إجراء')}</span>`}${f.actionItem ? (f.actionItem.status === 'open' ? `<button class="btn small ghost" data-proactive-resolve-action="${esc(f.actionItem.id)}">${L('Resolve action…', 'حل الإجراء…')}</button>` : `<button class="btn small ghost" data-proactive-reopen-action="${esc(f.actionItem.id)}">${L('Reopen action', 'إعادة فتح الإجراء')}</button>`) : ''}` : (f.projectId && ['open','acknowledged','snoozed'].includes(f.status) ? `<button class="btn small" data-proactive-create-action="${esc(f.id)}">${L('Create action…', 'إنشاء إجراء…')}</button>` : '')}
      </div>
      ${f.responsePolicy === 'auto_remediate' || f.responsePolicy === 'remediate_and_verify' ? `<div class="muted small" style="margin-top:6px;">${L('Policy metadata only in this slice — automatic remediation is not executed.', 'بيانات السياسة فقط في هذه المرحلة — لا يتم تنفيذ المعالجة التلقائية.')}</div>` : ''}
    </div>`).join('') : `<div class="empty"><h3>${L('No active findings', 'لا توجد نتائج نشطة')}</h3><p>${L('Proactive scans inspect canonical prompts, acceptance criteria, requirements, verification findings and objectives. Nothing detected right now.', 'تفحص العمليات الاستباقية المطالبات الحالية ومعايير القبول والمتطلبات ونتائج التحقق والأهداف. لا يوجد شيء مكتشف الآن.')}</p></div>`;
  const counts = data.summary?.bySeverity || {};
  const seconds = scan ? Math.round(scan.intervalMs / 1000) : 0;
  const backgroundLabel = scan?.enabled ? L(`Background scan every ${seconds}s`, `فحص خلفي كل ${seconds} ث`) : L('Background scan disabled', 'الفحص الخلفي متوقف');
  const lastLabel = scan?.last ? (ar ? `آخر فحص ${runStatusText(scan.last.status)} ${fmtTime(scan.last.finishedAt)}: +${scan.last.created} جديد، ${scan.last.updated} مرئي، ${scan.last.resolved} محلول${scan.last.error ? ' · ' + scan.last.error : ''}` : `last ${scan.last.status} ${fmtTime(scan.last.finishedAt)}: +${scan.last.created} new, ${scan.last.updated} seen, ${scan.last.resolved} resolved${scan.last.error ? ' · ' + scan.last.error : ''}`) : L('no background scan yet', 'لا يوجد فحص خلفي بعد');
  const scanNote = scan ? `<div class="row" style="margin-bottom:8px;"><span class="muted small">${esc(backgroundLabel)} · ${esc(lastLabel)}${scan.running ? ' · ' + L('running now', 'قيد التشغيل الآن') : ''}</span><button class="btn small ghost" data-proactive-schedule="toggle">${scan.enabled ? L('Pause background', 'إيقاف الفحص الخلفي مؤقتاً') : L('Resume background', 'استئناف الفحص الخلفي')}</button><button class="btn small ghost" data-proactive-schedule="interval">${L('Interval…', 'الفاصل الزمني…')}</button></div>` : `<div class="muted small" style="margin-bottom:8px;">${L('Background scan status unavailable.', 'حالة الفحص الخلفي غير متاحة.')}</div>`;
  const scanHistory = scan?.recent?.length ? `<details style="margin-bottom:8px;"><summary class="small muted">${L('Scan run history', 'سجل عمليات الفحص')} (${scan.recent.length})</summary>${scan.recent.slice(0, 20).map((r) => `<div class="small" style="margin-top:4px;">${esc(fmtTime(r.finishedAt))} · ${esc(ar ? (triggerAr[r.trigger] ?? r.trigger) : r.trigger)}${r.projectId ? ' · ' + L('project', 'مشروع') + ' ' + esc(r.projectId) : ''} · ${esc(runStatusText(r.status))} · +${r.created}/${r.updated}/${r.resolved}${r.error ? ' · ' + esc(r.error) : ''}</div>`).join('')}</details>` : '';
  const policyAudit = proactivePolicyAuditHtml(policyStatus, policyDeliveriesData);
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Proactive</h2><p>Deduplicated findings from real records. Detection and response policy are explicit; no fictional activity or automatic remediation is claimed.</p></div><div class="row"><button class="btn" data-proactive-policy-open>${L('Policy delivery…', 'توصيل السياسة…')}</button><button class="btn primary" data-proactive-scan>${L('Scan now', 'افحص الآن')}</button></div></div>
    ${scanNote}${scanHistory}${policyAudit}
    <div class="filters"><span class="chip active">${L('Active', 'نشطة')} <span class="n">${active.length}</span></span>${['critical','high','medium','low'].map((s) => `<span class="chip">${esc(ar ? (severityAr[s] ?? s) : s)} <span class="n">${counts[s] ?? 0}</span></span>`).join('')}</div>
    ${cards}
    <div class="muted small" style="margin-top:9px;">${L('Response policies', 'سياسات الاستجابة')}: observe · notify · recommend · create_backlog · auto_remediate · remediate_and_verify. ${L('Automatic backlog creation/remediation is outside this slice.', 'إنشاء الأعمال التلقائي والمعالجة التلقائية خارج هذه المرحلة.')}</div></div>`;
  localizeRenderedView();
}

async function proactiveAction(id, action) {
  if (!id) return;
  try {
    if (action === 'snooze') {
      const until = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await patch(`/api/v1/intelligence/findings/${encodeURIComponent(id)}`, { action: 'snooze', until });
    } else if (action === 'resolve') {
      const evidence = prompt('Paste resolution evidence (what changed / test result):'); if (!evidence || !evidence.trim()) return;
      await patch(`/api/v1/intelligence/findings/${encodeURIComponent(id)}`, { action: 'resolve', evidence: evidence.trim() });
    } else {
      await patch(`/api/v1/intelligence/findings/${encodeURIComponent(id)}`, { action });
    }
    await loadIntelligence(); toast('Finding updated.');
  } catch (error) { toast(error.message); }
}

const MISSION_STATUSES = ['draft','assessing','planning','ready','active','monitoring','waiting','blocked','reviewing','verified','completed','suspended','cancelled'];
async function loadMissions() {
  const data = await api('/api/v1/missions' + projectQuery());
  const items = data.missions || [];
  state.missions = items;
  await Promise.all(items.filter((m) => m && m.execution === undefined).map(async (m) => {
    try { const e = await api(`/api/v1/missions/${encodeURIComponent(m.id)}/execution`); if (e && typeof e === 'object') m.execution = e.execution || e; } catch { /* the ledger renders unavailable when absent */ }
  }));
  const cards = items.length ? items.map((m) => `<div class="card" style="margin-bottom:9px;">
      <div class="row"><span class="status st-${['completed','verified'].includes(m.missionStatus) ? 'done' : ['blocked','suspended'].includes(m.missionStatus) ? 'blocked' : ['active','monitoring','reviewing'].includes(m.missionStatus) ? 'in_progress' : 'pending'}">${esc(m.missionStatus)}</span><strong style="flex:1;">${esc(m.title)}</strong><span class="badge neutral">autonomy ${esc(m.autonomyLevel)}</span></div>
      <p style="margin:7px 0 5px;color:var(--muted);font-size:12.5px;">${esc(m.businessJustification || 'No business justification recorded')}</p>
      <div class="muted small"><strong>Scope:</strong> ${esc(m.scope || 'Not specified')} · <strong>Exclusions:</strong> ${esc(m.exclusions || 'None recorded')}</div>
      <div class="muted small" style="margin-top:4px;"><strong>Baseline:</strong> ${esc(m.baseline || '—')} → <strong>Current:</strong> ${esc(m.currentState || '—')} → <strong>Target:</strong> ${esc(m.targetState || '—')}</div>
      <div class="muted small" style="margin-top:5px;"><strong>Success criteria:</strong> ${(m.successCriteria || []).map((x) => `<span class="badge neutral">${esc(x)}</span>`).join(' ') || 'None recorded'}</div>
      <div class="muted small" style="margin-top:5px;"><strong>Verification:</strong> ${esc(m.verificationPolicy || 'Not specified')} · <strong>Stop:</strong> ${esc(m.stopConditions || 'Not specified')} · <strong>Escalation:</strong> ${esc(m.escalationPolicy || 'Not specified')}</div>
      <div class="muted small" style="margin-top:5px;"><strong>Limits:</strong> ${esc(JSON.stringify(m.resourceLimits || {}))} · <strong>Workforce:</strong> ${esc((m.workforce || []).join(', ') || 'Unassigned')} · <strong>Deadline:</strong> ${esc(m.deadline || '—')}</div>
      ${m.milestones.length ? `<div class="muted small" style="margin-top:5px;"><strong>Milestones:</strong> ${m.milestones.map((x) => `<span class="badge ${x.status === 'done' ? 'green' : x.status === 'blocked' ? 'red' : 'neutral'}">${esc(x.title)} · ${esc(x.status)}</span>`).join(' ')}</div>` : ''}
      <details style="margin-top:7px;"><summary class="small muted">History (${m.history?.length ?? 0})</summary>${(m.history || []).map((e) => `<div class="muted small" style="margin-top:4px;"><strong>${esc(e.type)}</strong> · ${esc(e.summary)} <span class="muted">— ${esc(e.actor)} · ${esc(fmtTime(e.createdAt))}</span></div>`).join('')}</details>
      <div class="row" style="margin-top:9px;"><select class="plain-select" data-mission-to="${esc(m.id)}" aria-label="Transition mission ${esc(m.title)}">${MISSION_STATUSES.map((s) => `<option value="${s}" ${s === m.missionStatus ? 'selected' : ''}>${s}</option>`).join('')}</select><button class="btn small" data-mission-transition="${esc(m.id)}">Apply transition</button><button class="btn small ghost" data-mission-replan="${esc(m.id)}">Replan scope…</button></div>
      ${missionExecutionHtml(m)}
    </div>`).join('') : '<div class="empty"><h3>No missions yet</h3><p>A Mission is a long-running, measurable objective with explicit scope, exclusions, budgets, autonomy and stop conditions. This foundation records lifecycle and replanning history; autonomous agent execution is not claimed.</p></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Missions</h2><p>Strategic objectives with lifecycle, bounded autonomy metadata, evidence-gated verification and immutable change history.</p></div><button class="btn primary" data-mission-new>＋ New mission</button></div>${cards}</div>`;
}
function openMissionModal() {
  openModal(`<h2 id="v3-modal-title">New mission</h2><p>Declare the outcome, boundaries and stop conditions. History is append-only; changes after this are recorded with reasons.</p>
    <div class="form-row"><label for="mission-title">Mission</label><input class="input" id="mission-title" placeholder="Commercial launch readiness" maxlength="240" /></div>
    <div class="form-row"><label for="mission-just">Business objective</label><input class="input" id="mission-just" placeholder="Why this mission matters" /></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mission-scope">Scope</label><input class="input" id="mission-scope" placeholder="Authorized scope" /></div><div class="form-row" style="flex:1;"><label for="mission-exclusions">Explicit exclusions</label><input class="input" id="mission-exclusions" placeholder="Out of scope" /></div></div>
    <div class="form-row"><label for="mission-criteria">Success criteria (one per line)</label><textarea class="input" id="mission-criteria" rows="2"></textarea></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mission-baseline">Baseline</label><input class="input" id="mission-baseline" /></div><div class="form-row" style="flex:1;"><label for="mission-current">Current state</label><input class="input" id="mission-current" /></div><div class="form-row" style="flex:1;"><label for="mission-target">Target state</label><input class="input" id="mission-target" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mission-autonomy">Autonomy level</label><select class="select" id="mission-autonomy">${['L0','L1','L2','L3','L4','L5','L6'].map((l) => `<option value="${l}" ${l === 'L1' ? 'selected' : ''}>${l}</option>`).join('')}</select></div><div class="form-row" style="flex:1;"><label for="mission-budget">Budget</label><input class="input" id="mission-budget" placeholder="$0 additional" /></div><div class="form-row" style="flex:1;"><label for="mission-deadline">Deadline</label><input class="input" id="mission-deadline" type="date" /></div></div>
    <div class="form-row"><label for="mission-verification">Verification policy</label><input class="input" id="mission-verification" placeholder="Independent verification required" /></div>
    <div class="form-row"><label for="mission-stop">Stop conditions</label><input class="input" id="mission-stop" placeholder="Owner denies scope; spend > $0; repeated failures" /></div>
    <div class="form-row"><label for="mission-workforce">Declared workforce (optional, comma-separated labels)</label><input class="input" id="mission-workforce" placeholder="engineer-a, independent-reviewer" /></div>
    <div class="muted small">Workforce labels are metadata used by the execution ledger's assignment rules; declaring a worker does not hire, authenticate or execute them.</div>
    <div class="form-actions"><button class="btn" id="mission-cancel">Cancel</button><button class="btn primary" id="mission-save">Create mission</button></div>`);
  $('#mission-cancel').onclick = closeModal;
  $('#mission-save').onclick = async () => {
    if (!state.projectId) { toast('Select an explicit project first.'); return; }
    const body = {
      projectId: state.projectId, title: $('#mission-title').value.trim(), businessJustification: $('#mission-just').value.trim() || null,
      scope: $('#mission-scope').value.trim() || null, exclusions: $('#mission-exclusions').value.trim() || null,
      successCriteria: $('#mission-criteria').value.split('\n').map((s) => s.trim()).filter(Boolean),
      baseline: $('#mission-baseline').value.trim() || null, currentState: $('#mission-current').value.trim() || null, targetState: $('#mission-target').value.trim() || null,
      autonomyLevel: $('#mission-autonomy').value, budget: $('#mission-budget').value.trim() || null, deadline: $('#mission-deadline').value || null,
      verificationPolicy: $('#mission-verification').value.trim() || null, stopConditions: $('#mission-stop').value.trim() || null,
      workforce: $('#mission-workforce').value.split(',').map((s) => s.trim()).filter(Boolean),
    };
    try { await post('/api/v1/missions', body); closeModal(); await loadMissions(); toast('Mission created in draft.'); } catch (error) { toast(error.message); }
  };
  $('#mission-title').focus();
}
async function missionTransition(id, to) {
  const body = { to };
  if (['verified','completed'].includes(to)) { const ev = prompt('Evidence for this transition (required):'); if (!ev || !ev.trim()) return; body.evidence = ev.trim(); }
  if (['blocked','suspended','cancelled'].includes(to)) { const note = prompt('Reason for this transition (required):'); if (!note || !note.trim()) return; body.note = note.trim(); }
  try { await post(`/api/v1/missions/${encodeURIComponent(id)}/transition`, body); await loadMissions(); toast(`Mission moved to ${to}.`); } catch (error) { toast(error.message); }
}
async function missionReplan(id) {
  const reason = prompt('Reason for replanning (required):'); if (!reason || !reason.trim()) return;
  const current = (await api('/api/v1/missions/' + encodeURIComponent(id))).successCriteria || [];
  const next = prompt('Updated success criteria (one per line):', current.join('\n')); if (next == null) return;
  try {
    await post(`/api/v1/missions/${encodeURIComponent(id)}/replan`, { reason: reason.trim(), changes: { successCriteria: next.split('\n').map((s) => s.trim()).filter(Boolean) } });
    await loadMissions(); toast('Mission replanned; prior and new scope recorded in history.');
  } catch (error) { toast(error.message); }
}

function missionActorFor(missionId) {
  return (state.missionActors || {})[missionId] || (state.missions || []).find((m) => m.id === missionId)?.owner || 'owner';
}
function missionActorFromCard(el) {
  const card = el.closest('[data-mission-exec-card]');
  return card?.querySelector('[data-mission-actor]')?.value.trim() || 'owner';
}
function missionOpenEscalations(e) {
  if (Array.isArray(e?.openEscalations)) return e.openEscalations.filter((x) => x.status === 'open');
  if (Array.isArray(e?.escalations)) return e.escalations.filter((x) => x.status === 'open');
  return [];
}
function missionStepEvidenceHtml(step) {
  const bits = [];
  if (step.submission) bits.push(`<details style="margin-top:3px;"><summary class="small muted">Submission evidence</summary><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:8px;max-height:200px;overflow:auto;">${esc(step.submission.evidence || '')}</pre><div class="muted small">by ${esc(step.submission.submittedBy || '—')} · ${esc(fmtTime(step.submission.submittedAt))}${step.submission.summary ? ' · ' + esc(step.submission.summary) : ''}</div></details>`);
  if (step.verification) bits.push(`<details style="margin-top:3px;"><summary class="small muted">Verification — ${step.verification.accepted ? 'accepted' : 'rejected'}</summary><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:8px;max-height:200px;overflow:auto;">${esc(step.verification.evidence || 'No independent evidence recorded.')}</pre><div class="muted small">by ${esc(step.verification.verifiedBy || '—')} · ${esc(fmtTime(step.verification.verifiedAt))}${step.verification.note ? ' · note: ' + esc(step.verification.note) : ''}</div></details>`);
  if (step.lastRejection) bits.push(`<details style="margin-top:3px;"><summary class="small muted">Last rejection — cycle ${esc(step.lastRejection.cycle ?? '—')}</summary><div class="muted small">by ${esc(step.lastRejection.rejectedBy || '—')} · ${esc(fmtTime(step.lastRejection.rejectedAt))}${step.lastRejection.note ? ' · note: ' + esc(step.lastRejection.note) : ''}${step.lastRejection.evidence ? ' · evidence: ' + esc(step.lastRejection.evidence) : ''}</div></details>`);
  return bits.length ? bits.join('') : '<span class="muted small">No evidence yet.</span>';
}
function missionStepActionsHtml(m, e, step) {
  if (!e.authorized || e.stop) return '<span class="muted small">—</span>';
  const parts = [];
  const workforce = Array.isArray(m.workforce) ? m.workforce : [];
  const openEsc = missionOpenEscalations(e).some((x) => x.stepKey === step.key && x.status === 'open');
  if (step.status === 'queued' && e.canPlan) {
    if (workforce.length) parts.push(`<div class="row" style="margin-top:0;"><select class="select" data-mission-assignee="${esc(step.key)}" data-mission-id="${esc(m.id)}" aria-label="Workforce assignee for step ${esc(step.key)}" style="max-width:190px;">${workforce.map((w) => `<option value="${esc(w)}">${esc(w)}</option>`).join('')}</select><button class="btn small" data-mission-assign="${esc(step.key)}" data-mission-id="${esc(m.id)}">Assign</button></div>`);
    else parts.push('<span class="muted small">No declared workforce — assignment is unavailable. Declare mission.workforce via the missions API before assigning.</span>');
  }
  if (step.status === 'assigned' && e.canExecute) {
    const ready = Array.isArray(e.readyStepKeys) && e.readyStepKeys.includes(step.key);
    const title = !ready ? 'Every dependency must be verified and no open step escalation may exist before starting.' : 'Start as the assignee named in the actor label.';
    parts.push(`<button class="btn small primary" data-mission-start="${esc(step.key)}" data-mission-id="${esc(m.id)}" ${ready && !openEsc ? '' : 'disabled'} title="${esc(title)}">Start</button><div class="muted small">Actor must be the assignee (${esc(step.assignee || '—')}).</div>`);
  }
  if (step.status === 'in_progress' && e.canExecute) parts.push(`<button class="btn small primary" data-mission-submit="${esc(step.key)}" data-mission-id="${esc(m.id)}">Submit evidence…</button>`);
  if (step.status === 'submitted' && e.canVerify) parts.push(`<button class="btn small primary" data-mission-verify="${esc(step.key)}" data-mission-id="${esc(m.id)}">Verify…</button><div class="muted small">Owner or a different declared workforce member; not the assignee.</div>`);
  if (!['verified', 'blocked'].includes(step.status) && (e.canPlan || e.canExecute || e.canVerify)) parts.push(`<button class="btn small ghost" data-mission-escalate="${esc(step.key)}" data-mission-id="${esc(m.id)}">Escalate…</button>`);
  return parts.length ? parts.join('') : '<span class="muted small">No action available in this state.</span>';
}
function missionExecutionHtml(m) {
  const e = m.execution;
  if (!e || typeof e !== 'object') return '<div class="card" style="margin-top:8px;box-shadow:none;"><strong>Execution ledger</strong><div class="muted small" style="margin-top:4px;">Execution ledger unavailable on this runtime response.</div></div>';
  const auth = e.authorization || null;
  const limits = e.limits || auth?.limits || {};
  const stop = e.stop || null;
  const counts = e.counts || {};
  const steps = Array.isArray(e.steps) ? e.steps : [];
  const escalations = Array.isArray(e.escalations) ? e.escalations : [];
  const openEscCount = missionOpenEscalations(e).length;
  const execEvents = (m.history || []).filter((ev) => ev.detail && ev.detail.execution === true);
  const canAuthorize = !auth && !stop && ['planning', 'ready', 'active', 'monitoring'].includes(m.missionStatus);
  const canStop = !!auth && !stop && !['completed', 'cancelled'].includes(m.missionStatus) && (e.canPlan || e.canExecute || e.canVerify);
  const canEscalate = !!auth && !stop && (e.canPlan || e.canExecute || e.canVerify);
  const stepRows = steps.map((step) => `<tr>
      <td><code>${esc(step.key)}</code><div>${esc(step.title)}</div>${step.description ? `<div class="muted small">${esc(step.description)}</div>` : ''}${step.escalationId ? `<div class="muted small">escalation ${esc(step.escalationId)}</div>` : ''}</td>
      <td>${Array.isArray(step.dependsOn) && step.dependsOn.length ? step.dependsOn.map((d) => `<span class="badge neutral">${esc(d)}</span>`).join(' ') : '—'}</td>
      <td><span class="badge ${step.status === 'verified' ? 'green' : step.status === 'blocked' ? 'red' : step.status === 'submitted' ? 'blue' : step.status === 'in_progress' ? 'orange' : 'neutral'}">${esc(step.status)}</span>${step.blockedReason ? `<div class="muted small">${esc(step.blockedReason)}</div>` : ''}${step.haltedFrom ? `<div class="muted small">halted from ${esc(step.haltedFrom)}</div>` : ''}</td>
      <td>${esc(step.assignee || '—')}${step.assignedBy ? `<div class="muted small">by ${esc(step.assignedBy)}</div>` : ''}</td>
      <td>${esc(step.attempts ?? 0)} / ${esc(step.corrections ?? 0)}</td>
      <td>${missionStepEvidenceHtml(step)}</td>
      <td>${missionStepActionsHtml(m, e, step)}</td>
    </tr>`).join('');
  const escalationHtml = escalations.length ? escalations.map((es) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title"><span class="badge ${es.status === 'open' ? 'orange' : 'green'}">${esc(es.status || 'open')}</span> <span class="badge neutral">${esc(es.condition || 'condition')}</span> ${es.stepKey ? `step <code>${esc(es.stepKey)}</code>` : 'mission-level'} <code>${esc(es.id || '—')}</code></div><div class="criterion-evidence">${esc(es.reason || 'No reason recorded.')} · raised by ${esc(es.raisedBy || '—')} · ${esc(fmtTime(es.raisedAt))}${es.source ? ' · source ' + esc(es.source) : ''}${es.resolution ? ' · resolution: ' + esc(es.resolution) + ' (' + esc(es.resolvedBy || '—') + ', ' + esc(fmtTime(es.resolvedAt)) + ')' : ''}</div></div>${es.status === 'open' && canEscalate ? `<button class="btn small" data-mission-resolve="${esc(es.id)}" data-mission-id="${esc(m.id)}">Resolve…</button>` : ''}</div>`).join('') : '<div class="muted small">No escalations recorded.</div>';
  const execEventHtml = execEvents.length ? `<details style="margin-top:6px;"><summary class="small muted">Execution events in history (${execEvents.length})</summary>${execEvents.map((ev) => `<div class="muted small" style="margin-top:3px;"><strong>${esc(ev.type)}</strong>${ev.detail?.kind ? ' · ' + esc(ev.detail.kind) : ''} — ${esc(ev.summary)} <span class="muted">· ${esc(ev.actor)} · ${esc(fmtTime(ev.createdAt))}</span></div>`).join('')}</details>` : '';
  return `<div class="card" data-mission-exec-card="${esc(m.id)}" style="margin-top:8px;box-shadow:none;padding:12px;">
    <div class="row"><strong>Execution ledger</strong><span class="badge ${e.state === 'active' ? 'green' : e.state === 'stopped' ? 'red' : e.state === 'not_authorized' ? 'neutral' : 'orange'}">${esc(e.state || 'not_authorized')}</span><span class="badge green">$0 spend boundary</span><span class="badge neutral">records state only</span><span class="badge neutral">canPlan ${e.canPlan ? 'yes' : 'no'}</span><span class="badge neutral">canExecute ${e.canExecute ? 'yes' : 'no'}</span><span class="badge neutral">canVerify ${e.canVerify ? 'yes' : 'no'}</span></div>
    <div class="muted small" style="margin-top:4px;">Records state only — no agent, tool, provider, payment or destructive action is run from this ledger. Spend is fixed at $0.</div>
    ${auth ? `<div class="small" style="margin-top:5px;"><strong>Authorization:</strong> <code>${esc(auth.id)}</code> · by ${esc(auth.authorizedBy || '—')} · ${esc(fmtTime(auth.authorizedAt))}${auth.note ? ' · ' + esc(auth.note) : ''}</div><div class="muted small" style="margin-top:3px;">Grant limits: maxSpendUsd $0 · maxSteps ${esc(limits.maxSteps ?? '—')} · maxActiveSteps ${esc(limits.maxActiveSteps ?? '—')} · maxCorrectionCycles ${esc(limits.maxCorrectionCycles ?? '—')} · actual spend $0</div>` : '<div class="muted small" style="margin-top:5px;">Not owner-authorized yet. An owner must explicitly authorize a $0 execution slice before steps can be queued or assigned.</div>'}
    ${stop ? `<div class="card" style="margin-top:6px;border-color:#ef4444;"><strong>Execution stopped:</strong> ${esc(stop.condition || '—')} — ${esc(stop.reason || '—')}<div class="muted small">by ${esc(stop.stoppedBy || '—')} · ${esc(fmtTime(stop.stoppedAt))} · terminal for this ledger (no resume).</div></div>` : ''}
    <div class="row" style="margin-top:6px;"><span class="badge neutral">queued ${esc(counts.queued ?? 0)}</span><span class="badge neutral">assigned ${esc(counts.assigned ?? 0)}</span><span class="badge orange">in progress ${esc(counts.in_progress ?? 0)}</span><span class="badge blue">submitted ${esc(counts.submitted ?? 0)}</span><span class="badge green">verified ${esc(counts.verified ?? 0)}</span><span class="badge ${counts.blocked ? 'red' : 'neutral'}">blocked ${esc(counts.blocked ?? 0)}</span><span class="muted small">ready steps: ${esc((e.readyStepKeys || []).join(', ') || 'none')} · active: ${esc((e.activeStepKeys || []).join(', ') || 'none')} · open escalations: ${esc(openEscCount)}</span></div>
    ${auth ? `<div class="form-row" style="margin-top:7px;"><label for="mission-actor-${esc(m.id)}">Actor label for the next execution action (server remains authoritative)</label><input class="input" id="mission-actor-${esc(m.id)}" data-mission-actor="${esc(m.id)}" value="${esc((state.missionActors || {})[m.id] || m.owner || 'owner')}" maxlength="120" /><div class="muted small" style="margin-top:3px;">Owner actions require the mission owner label. Start/submit require the step's assignee; verification requires the owner or another declared workforce member. The API route must bind the authenticated identity and must not trust this label as an authorization decision.</div></div>` : ''}
    <div class="row" style="margin-top:7px;">${canAuthorize ? `<button class="btn small primary" data-mission-authorize="${esc(m.id)}">Authorize $0 execution…</button>` : ''}${auth && e.canPlan ? `<button class="btn small" data-mission-add-steps="${esc(m.id)}">Queue steps…</button>` : ''}${canEscalate ? `<button class="btn small ghost" data-mission-escalate-mission="${esc(m.id)}">Record escalation…</button>` : ''}${canStop ? `<button class="btn small ghost" data-mission-stop="${esc(m.id)}">Stop execution…</button>` : ''}</div>
    ${steps.length ? `<div style="overflow-x:auto;margin-top:8px;"><table class="cmp"><thead><tr><th>Step</th><th>Depends on</th><th>Status</th><th>Assignee</th><th>Attempts / corrections</th><th>Evidence</th><th>Actions</th></tr></thead><tbody>${stepRows}</tbody></table></div>` : '<div class="muted small" style="margin-top:7px;">No steps queued in this ledger.</div>'}
    <div class="section-heading muted small" style="margin-top:9px;">Escalations (${escalations.length})</div>
    ${escalationHtml}
    ${execEventHtml}
  </div>`;
}
function openMissionAuthorizeModal(missionId) {
  const m = (state.missions || []).find((x) => x.id === missionId); if (!m) { toast('Mission not found.'); return; }
  const actor = missionActorFor(missionId);
  openModal(`<h2 id="v3-modal-title">Authorize $0 execution — ${esc(m.title)}</h2>
    <p>Record one owner grant for this mission's execution slice. Additional spend is fixed at <strong>$0</strong> and cannot be raised here. The service enforces maxSteps, maxActiveSteps and maxCorrectionCycles and cannot silently widen the grant. This records state only — no agent or paid action is run.</p>
    <div class="form-row"><label for="mission-auth-note">Authorization note (optional)</label><textarea class="input" id="mission-auth-note" rows="2" maxlength="2000" placeholder="Owner approves this bounded $0 slice"></textarea></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mission-auth-max-steps">maxSteps (blank = effective default; 1–100)</label><input class="input" id="mission-auth-max-steps" type="number" min="1" max="100" step="1" /></div><div class="form-row" style="flex:1;"><label for="mission-auth-max-active">maxActiveSteps (blank = default; 1–10)</label><input class="input" id="mission-auth-max-active" type="number" min="1" max="10" step="1" /></div><div class="form-row" style="flex:1;"><label for="mission-auth-max-corrections">maxCorrectionCycles (blank = default; 0–10)</label><input class="input" id="mission-auth-max-corrections" type="number" min="0" max="10" step="1" /></div></div>
    <div class="muted small">Limits may only tighten the effective mission or default limits. maxSpendUsd: 0 is always included. Re-authorizing is refused by the service.</div>
    <div class="form-actions"><button class="btn" id="mission-auth-cancel">Cancel</button><button class="btn primary" id="mission-auth-save">Authorize $0 execution</button></div>`);
  $('#mission-auth-cancel').onclick = closeModal;
  $('#mission-auth-save').onclick = async () => {
    try {
      const limits = { maxSpendUsd: 0 };
      for (const [id, key, min, max] of [['mission-auth-max-steps', 'maxSteps', 1, 100], ['mission-auth-max-active', 'maxActiveSteps', 1, 10], ['mission-auth-max-corrections', 'maxCorrectionCycles', 0, 10]]) {
        const raw = ($('#' + id)?.value || '').trim(); if (raw === '') continue;
        const value = Number(raw);
        if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${key} must be an integer from ${min} to ${max}, or blank.`);
        limits[key] = value;
      }
      const note = ($('#mission-auth-note')?.value || '').trim();
      const r = await post(`/api/v1/missions/${encodeURIComponent(missionId)}/execution/authorize`, { note: note || null, limits, actor, projectId: state.projectId });
      const authId = r?.execution?.authorization?.id || r?.authorization?.id || '';
      closeModal(); await loadMissions(); toast(`Execution authorized${authId ? ': ' + authId : ''} — $0 spend boundary.`);
    } catch (error) { toast(error.message); }
  };
  $('#mission-auth-note').focus();
}
function addMissionStepRow(item = {}) {
  const host = $('#mission-steps-rows'); if (!host) return;
  const row = document.createElement('div');
  row.className = 'card'; row.dataset.missionStepRow = ''; row.style.cssText = 'padding:10px;margin-bottom:8px;box-shadow:none;';
  row.innerHTML = '<div class="row" style="align-items:flex-end;"><div class="form-row" style="flex:1;min-width:150px;"><label>Key (letters, digits, . _ -)</label><input class="input" data-mission-step-field="key" maxlength="64" placeholder="draft-plan" /></div><div class="form-row" style="flex:2;min-width:200px;"><label>Title (required)</label><input class="input" data-mission-step-field="title" maxlength="240" /></div><button type="button" class="btn small ghost" data-mission-step-remove>Remove row</button></div><div class="form-row"><label>Description (optional)</label><input class="input" data-mission-step-field="description" maxlength="1000" /></div><div class="form-row"><label>Depends on keys (comma-separated, optional)</label><input class="input" data-mission-step-field="dependsOn" placeholder="draft-plan, review-plan" /></div>';
  const set = (field, value) => { const el = row.querySelector(`[data-mission-step-field="${field}"]`); if (el) el.value = value == null ? '' : String(value); };
  set('key', item.key); set('title', item.title); set('description', item.description);
  set('dependsOn', Array.isArray(item.dependsOn) ? item.dependsOn.join(', ') : (item.dependsOn || ''));
  row.querySelector('[data-mission-step-remove]').onclick = () => row.remove();
  host.appendChild(row);
}
function openMissionQueueStepsModal(missionId) {
  const m = (state.missions || []).find((x) => x.id === missionId); const e = m?.execution;
  if (!m || !e?.authorization?.id) { toast('Authorize execution first.'); return; }
  const actor = missionActorFor(missionId);
  openWideModal(`<h2 id="v3-modal-title">Queue owner-supplied steps — ${esc(m.title)}</h2>
    <p>Write the decomposition explicitly. No automatic or LLM decomposition is performed. Each step is recorded at <strong>estimatedCostUsd: 0</strong>; dependencies must already exist or be in this batch, and cycles are rejected by the service. Queueing records a plan only — no agent executes it here.</p>
    <div class="muted small">Grant limits: maxSteps ${esc(e.limits?.maxSteps ?? '—')} · maxActiveSteps ${esc(e.limits?.maxActiveSteps ?? '—')} · maxCorrectionCycles ${esc(e.limits?.maxCorrectionCycles ?? '—')} · authorization <code>${esc(e.authorization.id)}</code>. Steps already queued: ${esc((e.steps || []).length)}.</div>
    <div id="mission-steps-rows" style="margin-top:8px;max-height:42vh;overflow:auto;"></div>
    <div class="row"><button class="btn small" id="mission-steps-add" type="button">＋ Add step row</button></div>
    <div class="form-actions"><button class="btn" id="mission-steps-cancel">Cancel</button><button class="btn primary" id="mission-steps-save">Queue steps</button></div>`);
  addMissionStepRow();
  $('#mission-steps-add').onclick = () => addMissionStepRow();
  $('#mission-steps-cancel').onclick = closeModal;
  $('#mission-steps-save').onclick = async () => {
    try {
      const rows = Array.from(document.querySelectorAll('#mission-steps-rows [data-mission-step-row]'));
      const steps = [];
      for (const row of rows) {
        const value = (field) => (row.querySelector(`[data-mission-step-field="${field}"]`)?.value || '').trim();
        const key = value('key'); const title = value('title'); const description = value('description'); const deps = value('dependsOn');
        if (!key && !title && !description && !deps) continue;
        if (!key) throw new Error('Every non-empty row needs a step key.');
        if (!title) throw new Error(`Step "${key}" needs a title.`);
        const step = { key, title, dependsOn: deps ? deps.split(',').map((d) => d.trim()).filter(Boolean) : [], estimatedCostUsd: 0 };
        if (description) step.description = description;
        steps.push(step);
      }
      if (!steps.length) throw new Error('Add at least one step row.');
      await post(`/api/v1/missions/${encodeURIComponent(missionId)}/execution/steps`, { steps, actor, authorizationId: e.authorization.id, projectId: state.projectId });
      closeModal(); await loadMissions(); toast(`Queued ${steps.length} owner-supplied step(s).`);
    } catch (error) { toast(error.message); }
  };
}
function openMissionSubmitModal(missionId, stepKey, actor) {
  const m = (state.missions || []).find((x) => x.id === missionId); const e = m?.execution;
  if (!e?.authorization?.id) { toast('Execution is not authorized.'); return; }
  const step = (e.steps || []).find((s) => s.key === stepKey); if (!step) { toast('Step not found.'); return; }
  openWideModal(`<h2 id="v3-modal-title">Submit step evidence — ${esc(stepKey)}</h2>
    <p>Submit recorded text evidence for <strong>${esc(step.title)}</strong> as ${esc(actor)}. Evidence is required (max 8000 characters). This records state only — no command, file or agent is executed. The assigned worker must submit; actualCostUsd is fixed at $0.</p>
    <div class="form-row"><label for="mission-submit-evidence">Evidence (required)</label><textarea class="input" id="mission-submit-evidence" rows="5" maxlength="8000" placeholder="Test log, artifact reference or observed result"></textarea></div>
    <div class="form-row"><label for="mission-submit-summary">Summary (optional)</label><input class="input" id="mission-submit-summary" maxlength="2000" /></div>
    <div class="form-actions"><button class="btn" id="mission-submit-cancel">Cancel</button><button class="btn primary" id="mission-submit-save">Submit evidence</button></div>`);
  $('#mission-submit-cancel').onclick = closeModal;
  $('#mission-submit-save').onclick = async () => {
    try {
      const evidence = ($('#mission-submit-evidence')?.value || '').trim();
      if (!evidence) throw new Error('Submitting a step requires evidence.');
      const summary = ($('#mission-submit-summary')?.value || '').trim();
      await post(`/api/v1/missions/${encodeURIComponent(missionId)}/execution/steps/${encodeURIComponent(stepKey)}/submit`, { evidence, summary: summary || null, actualCostUsd: 0, actor, authorizationId: e.authorization.id, projectId: state.projectId });
      closeModal(); await loadMissions(); toast('Step submitted for independent verification.');
    } catch (error) { toast(error.message); }
  };
  $('#mission-submit-evidence').focus();
}
function openMissionVerifyModal(missionId, stepKey, actor) {
  const m = (state.missions || []).find((x) => x.id === missionId); const e = m?.execution;
  if (!e?.authorization?.id) { toast('Execution is not authorized.'); return; }
  const step = (e.steps || []).find((s) => s.key === stepKey); if (!step) { toast('Step not found.'); return; }
  openWideModal(`<h2 id="v3-modal-title">Independent verification — ${esc(stepKey)}</h2>
    <p>Review the submission evidence for <strong>${esc(step.title)}</strong>. The assignee (${esc(step.assignee || '—')}) cannot verify this step. Accept requires independent evidence; reject requires a note or evidence. This records a state decision only — no automatic verification or re-run is performed.</p>
    ${step.submission ? `<div class="card" style="box-shadow:none;padding:10px;"><strong>Submitted evidence</strong><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:8px;max-height:200px;overflow:auto;">${esc(step.submission.evidence || '')}</pre><div class="muted small">by ${esc(step.submission.submittedBy || '—')} · ${esc(fmtTime(step.submission.submittedAt))}${step.submission.summary ? ' · ' + esc(step.submission.summary) : ''}</div></div>` : ''}
    <div class="form-row"><label for="mission-verify-decision">Decision</label><select class="select" id="mission-verify-decision"><option value="accept">accept</option><option value="reject">reject</option></select></div>
    <div class="form-row"><label for="mission-verify-evidence">Independent evidence (required to accept)</label><textarea class="input" id="mission-verify-evidence" rows="3" maxlength="8000"></textarea></div>
    <div class="form-row"><label for="mission-verify-note">Note (required to reject without evidence)</label><input class="input" id="mission-verify-note" maxlength="2000" /></div>
    <div class="form-actions"><button class="btn" id="mission-verify-cancel">Cancel</button><button class="btn primary" id="mission-verify-save">Record verification</button></div>`);
  $('#mission-verify-cancel').onclick = closeModal;
  $('#mission-verify-save').onclick = async () => {
    try {
      const decision = $('#mission-verify-decision')?.value === 'reject' ? 'reject' : 'accept';
      const evidence = ($('#mission-verify-evidence')?.value || '').trim(); const note = ($('#mission-verify-note')?.value || '').trim();
      if (decision === 'accept' && !evidence) throw new Error('Accept requires independent evidence.');
      if (decision === 'reject' && !evidence && !note) throw new Error('Reject requires a note or evidence.');
      await post(`/api/v1/missions/${encodeURIComponent(missionId)}/execution/steps/${encodeURIComponent(stepKey)}/verify`, { decision, evidence: evidence || null, note: note || null, actor, authorizationId: e.authorization.id, projectId: state.projectId });
      closeModal(); await loadMissions(); toast(`Step verification recorded: ${decision}.`);
    } catch (error) { toast(error.message); }
  };
  $('#mission-verify-evidence').focus();
}
function openMissionStopModal(missionId, actor) {
  const m = (state.missions || []).find((x) => x.id === missionId); if (!m) { toast('Mission not found.'); return; }
  openModal(`<h2 id="v3-modal-title">Stop execution — ${esc(m.title)}</h2>
    <p>Stopping this execution ledger is <strong>terminal — no resume</strong>. Every non-terminal step becomes blocked (<code>execution_stopped</code>), ready steps empty, and all later execution mutations are rejected. Verified steps stay verified. The mission lifecycle status is not changed by this action.</p>
    <div class="form-row"><label for="mission-stop-condition">Condition (required, max 200 chars)</label><input class="input" id="mission-stop-condition" maxlength="200" placeholder="owner_request" /></div>
    <div class="form-row"><label for="mission-stop-reason">Reason (required, max 2000 chars)</label><textarea class="input" id="mission-stop-reason" rows="3" maxlength="2000"></textarea></div>
    <div class="form-actions"><button class="btn" id="mission-stop-cancel">Cancel</button><button class="btn danger" id="mission-stop-save">Stop execution</button></div>`);
  $('#mission-stop-cancel').onclick = closeModal;
  $('#mission-stop-save').onclick = async () => {
    try {
      const condition = ($('#mission-stop-condition')?.value || '').trim(); const reason = ($('#mission-stop-reason')?.value || '').trim();
      if (!condition) throw new Error('Stop condition is required.');
      if (!reason) throw new Error('Stop reason is required.');
      await post(`/api/v1/missions/${encodeURIComponent(missionId)}/execution/stop`, { condition, reason, actor, projectId: state.projectId });
      closeModal(); await loadMissions(); toast('Execution stopped (terminal for this ledger).');
    } catch (error) { toast(error.message); }
  };
  $('#mission-stop-condition').focus();
}
function openMissionEscalateModal(missionId, actor, presetStepKey = '') {
  const m = (state.missions || []).find((x) => x.id === missionId); const e = m?.execution;
  if (!e?.authorization?.id) { toast('Execution is not authorized.'); return; }
  const eligible = (e.steps || []).filter((s) => !['verified', 'blocked'].includes(s.status));
  const stepOptions = '<option value="">Mission-level flag only (no step is blocked)</option>' + eligible.map((s) => `<option value="${esc(s.key)}" ${s.key === presetStepKey ? 'selected' : ''}>${esc(s.key)} · ${esc(s.title)} · ${esc(s.status)}</option>`).join('');
  openModal(`<h2 id="v3-modal-title">Record escalation — ${esc(m.title)}</h2>
    <p>Record a mission-level flag or block one step pending an owner decision. An open step escalation blocks that step; a mission-level escalation is only a recorded flag and does not change mission status. A manual step escalation restores the previous status when the owner resolves it; a correction-cycle block stays blocked.</p>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mission-escalate-condition">Condition (max 200 chars)</label><input class="input" id="mission-escalate-condition" maxlength="200" value="owner_attention" /></div><div class="form-row" style="flex:1;"><label for="mission-escalate-step">Scope</label><select class="select" id="mission-escalate-step">${stepOptions}</select></div></div>
    <div class="form-row"><label for="mission-escalate-reason">Reason (required, max 2000 chars)</label><textarea class="input" id="mission-escalate-reason" rows="3" maxlength="2000"></textarea></div>
    <div class="form-actions"><button class="btn" id="mission-escalate-cancel">Cancel</button><button class="btn primary" id="mission-escalate-save">Record escalation</button></div>`);
  $('#mission-escalate-cancel').onclick = closeModal;
  $('#mission-escalate-save').onclick = async () => {
    try {
      const reason = ($('#mission-escalate-reason')?.value || '').trim(); if (!reason) throw new Error('Escalation reason is required.');
      const condition = ($('#mission-escalate-condition')?.value || '').trim() || 'owner_attention';
      const stepKey = $('#mission-escalate-step')?.value || null;
      await post(`/api/v1/missions/${encodeURIComponent(missionId)}/execution/escalations`, { condition, reason, stepKey, actor, authorizationId: e.authorization.id, projectId: state.projectId });
      closeModal(); await loadMissions(); toast(stepKey ? `Escalation recorded; step ${stepKey} blocked pending owner decision.` : 'Mission-level escalation recorded.');
    } catch (error) { toast(error.message); }
  };
  $('#mission-escalate-reason').focus();
}
function openMissionResolveModal(missionId, escalationId, actor) {
  const m = (state.missions || []).find((x) => x.id === missionId); const e = m?.execution;
  const es = (e?.escalations || []).find((x) => x.id === escalationId); if (!es) { toast('Escalation not found.'); return; }
  openModal(`<h2 id="v3-modal-title">Resolve escalation — ${esc(es.id)}</h2>
    <p>Owner resolution of <strong>${esc(es.condition || 'escalation')}</strong>${es.stepKey ? ` for step <code>${esc(es.stepKey)}</code>` : ' (mission-level)'}.</p>
    <div class="card" style="box-shadow:none;padding:10px;"><div class="muted small">Reason: ${esc(es.reason || '—')}</div><div class="muted small">Raised by ${esc(es.raisedBy || '—')} · ${esc(fmtTime(es.raisedAt))}${es.source ? ' · source ' + esc(es.source) : ''}</div></div>
    <div class="form-row"><label for="mission-resolve-resolution">Resolution (required, max 2000 chars)</label><textarea class="input" id="mission-resolve-resolution" rows="3" maxlength="2000"></textarea></div>
    <div class="muted small">Resolving closes this escalation record. A step blocked by a manual step escalation returns to its previous non-terminal status; a correction-cycle-limit block stays blocked.</div>
    <div class="form-actions"><button class="btn" id="mission-resolve-cancel">Cancel</button><button class="btn primary" id="mission-resolve-save">Resolve escalation</button></div>`);
  $('#mission-resolve-cancel').onclick = closeModal;
  $('#mission-resolve-save').onclick = async () => {
    try {
      const resolution = ($('#mission-resolve-resolution')?.value || '').trim(); if (!resolution) throw new Error('Resolution is required.');
      await post(`/api/v1/missions/${encodeURIComponent(missionId)}/execution/escalations/${encodeURIComponent(escalationId)}/resolve`, { escalationId, resolution, actor, projectId: state.projectId });
      closeModal(); await loadMissions(); toast('Escalation resolved.');
    } catch (error) { toast(error.message); }
  };
  $('#mission-resolve-resolution').focus();
}

const REALITY_DIMENSIONS = ['requirements','implementation','integration','runtime','user_journey','business_outcome','operational_readiness'];
const REALITY_EVIDENCE_TYPES = ['source_reference','commit','git_diff','test_execution','browser_screenshot','browser_trace','synthetic_workflow','api_verification','build_output','review_record','deployment_identifier','runtime_health','business_metric'];
async function loadReality() {
  if (!state.projectId) { $('#v3-view').innerHTML = '<div class="view-inner"><div class="empty"><h3>Select a project</h3><p>Engineering Reality evaluates capabilities inside one explicitly authorized project.</p></div></div>'; return; }
  const [data, readiness] = await Promise.all([
    api('/api/v1/reality/capabilities?projectId=' + encodeURIComponent(state.projectId)),
    api('/api/v1/reality/readiness?projectId=' + encodeURIComponent(state.projectId)),
  ]);
  state.realityCaps = data.capabilities || [];
  const caps = state.realityCaps.map((cap) => `<div class="card" style="margin-bottom:9px;">
      <div class="row"><span class="badge ${['degraded','regressed'].includes(cap.state) ? 'red' : cap.state === 'operationally_verified' ? 'green' : cap.state === 'proposed' ? 'neutral' : 'blue'}">${esc(cap.state)}</span><strong style="flex:1;">${esc(cap.name)}</strong><span class="muted small">${esc(cap.featureKey)}</span></div>
      <div class="muted small" style="margin-top:5px;"><strong>Claimed:</strong> ${esc(cap.claimedState)} · <strong>Verified from fresh evidence:</strong> ${esc(cap.verifiedState)} · <strong>Revision:</strong> ${esc(cap.currentRevision || '—')} · <strong>Fresh evidence:</strong> ${cap.freshness.fresh}/${cap.freshness.total}</div>
      ${cap.businessOutcome ? `<div class="muted small" style="margin-top:4px;"><strong>Business outcome:</strong> ${esc(cap.businessOutcome)}</div>` : ''}
      ${cap.requirementBlocked ? `<div class="card" style="margin-top:6px;border-color:#f97316;"><strong>Requirement blocker:</strong> ${cap.blockingRequirements.map((b) => esc(b.key || b.id) + ' (' + esc(b.status || b.reason) + ')').join(', ')}. Verified state is capped until linked requirements are independently verified.</div>` : ''}
      ${cap.incident ? `<div class="muted small" style="margin-top:5px;color:#ef4444;"><strong>Incident ${esc(cap.incident.state)}:</strong> ${esc(cap.incident.reason || '')}</div>` : ''}
      ${cap.missingDimensions.length ? `<div class="muted small" style="margin-top:5px;"><strong>Missing fresh evidence:</strong> ${cap.missingDimensions.map((d) => `<span class="badge neutral">${esc(d)}</span>`).join(' ')}</div>` : ''}
      ${cap.nextStep ? `<div class="muted small" style="margin-top:5px;"><strong>Next evidence step:</strong> ${esc(cap.nextStep.state)}${cap.nextStep.dimension ? ' · ' + esc(cap.nextStep.dimension) : ''}${cap.nextStep.evidenceType ? ' · ' + esc(cap.nextStep.evidenceType) : ''}</div>` : '<div class="muted small" style="margin-top:5px;"><strong>Next step:</strong> none — keep evidence fresh.</div>'}
      <details style="margin-top:7px;"><summary class="small muted">SHOW ME PROOF — ${cap.evidence.length} evidence item(s)</summary>${cap.evidence.map((e) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title">${esc(e.dimension)} · ${esc(e.evidenceType)} ${e.stale ? '<span class="badge red">stale</span>' : '<span class="badge green">fresh</span>'}</div><div class="criterion-evidence">${esc(e.reference)}${e.summary ? ' — ' + esc(e.summary) : ''}${e.stale ? ' · ' + esc(e.staleReasons.join(', ')) : ''}</div></div></div>`).join('') || '<div class="muted small">No evidence recorded. Claims remain proposed until proof exists.</div>'}</details>
      <div class="row" style="margin-top:9px;"><button class="btn small primary" data-reality-evidence="${esc(cap.id)}">+ Evidence</button><button class="btn small" data-reality-receipt-new="${esc(cap.id)}">Record local receipt…</button><button class="btn small ghost" data-reality-receipts="${esc(cap.id)}">Receipts…</button><button class="btn small ghost" data-reality-revision="${esc(cap.id)}">Set revision…</button><button class="btn small ghost" data-reality-incident="${esc(cap.id)}">Report incident…</button>${cap.incident ? `<button class="btn small" data-reality-clear="${esc(cap.id)}">Clear incident</button>` : ''}</div>
    </div>`).join('');
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Engineering Reality</h2><p>What is actually verified? State is computed from fresh evidence and linked requirement status — never assigned as an arbitrary score.</p></div><button class="btn primary" data-reality-new>＋ New capability</button></div>
    <div class="card" style="margin-bottom:12px;"><div class="row"><span class="status st-${readiness.ready ? 'done' : 'blocked'}">${readiness.ready ? 'Ready by fresh evidence' : 'Not ready'}</span></div><div class="muted small" style="margin-top:6px;">${readiness.reasons.length ? readiness.reasons.map((r) => `<div>• ${esc(r)}</div>`).join('') : 'No blocking reasons recorded.'}</div><div class="muted small" style="margin-top:5px;">Fresh evidence is invalidated by TTL, source revision or environment changes; stale claims drop back to their evidenced state.</div></div>
    ${caps || '<div class="empty"><h3>No capabilities registered</h3><p>Register a feature and add proof across requirements, implementation, integration, runtime, user journey, business outcome and operational readiness.</p></div>'}</div>`;
}
function openRealityModal() {
  openModal(`<h2 id="v3-modal-title">New capability</h2><p>Register the feature and the outcome it should achieve. Its initial verified state is proposed until evidence exists.</p>
    <div class="form-row"><label for="reality-name">Capability</label><input class="input" id="reality-name" placeholder="Appointment Booking" maxlength="240" /></div>
    <div class="form-row"><label for="reality-key">Feature key</label><input class="input" id="reality-key" placeholder="appointment-booking" maxlength="160" /></div>
    <div class="form-row"><label for="reality-outcome">Business outcome</label><input class="input" id="reality-outcome" placeholder="Patients can book without conflicting appointments" /></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="reality-rev">Current source revision</label><input class="input" id="reality-rev" placeholder="git commit or branch rev" /></div><div class="form-row" style="flex:1;"><label for="reality-env">Environment</label><input class="input" id="reality-env" placeholder="synthetic-test" /></div></div>
    <div class="form-actions"><button class="btn" id="reality-cancel">Cancel</button><button class="btn primary" id="reality-save">Create capability</button></div>`);
  $('#reality-cancel').onclick = closeModal;
  $('#reality-save').onclick = async () => {
    if (!state.projectId) { toast('Select an explicit project first.'); return; }
    try {
      await post('/api/v1/reality/capabilities', { projectId: state.projectId, name: $('#reality-name').value.trim(), featureKey: $('#reality-key').value.trim() || $('#reality-name').value.trim(), businessOutcome: $('#reality-outcome').value.trim() || null, currentRevision: $('#reality-rev').value.trim() || null, environment: $('#reality-env').value.trim() || null });
      closeModal(); await loadReality(); toast('Capability registered as proposed.');
    } catch (error) { toast(error.message); }
  };
  $('#reality-name').focus();
}
function openRealityEvidenceModal(capId) {
  const cap = (state.realityCaps || []).find((c) => c.id === capId); if (!cap) return;
  openModal(`<h2 id="v3-modal-title">Add evidence — ${esc(cap.name)}</h2><p>Proof must point to a real authorized artifact. It becomes stale when its TTL expires or the capability revision/environment changes.</p>
    <div class="row"><div class="form-row" style="flex:1;"><label for="ev-dimension">Dimension</label><select class="select" id="ev-dimension">${REALITY_DIMENSIONS.map((d) => `<option value="${d}">${d}</option>`).join('')}</select></div><div class="form-row" style="flex:1;"><label for="ev-type">Evidence type</label><select class="select" id="ev-type">${REALITY_EVIDENCE_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('')}</select></div></div>
    <div class="form-row"><label for="ev-ref">Evidence reference (test log, commit, screenshot, workflow, API result…)</label><input class="input" id="ev-ref" placeholder="reports/evidence/booking-journey.json" maxlength="2000" /></div>
    <div class="form-row"><label for="ev-summary">What this proves</label><input class="input" id="ev-summary" placeholder="Complete synthetic booking journey succeeded" /></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="ev-ttl">Valid for (seconds)</label><input class="input" id="ev-ttl" type="number" value="604800" min="1" /></div><div class="form-row" style="flex:1;"><label for="ev-conf">Confidence (0–1)</label><input class="input" id="ev-conf" type="number" value="0.8" min="0" max="1" step="0.05" /></div></div>
    <div class="form-actions"><button class="btn" id="ev-cancel">Cancel</button><button class="btn primary" id="ev-save">Add evidence</button></div>`);
  $('#ev-cancel').onclick = closeModal;
  $('#ev-save').onclick = async () => {
    try {
      await post(`/api/v1/reality/capabilities/${encodeURIComponent(capId)}/evidence`, { dimension: $('#ev-dimension').value, evidenceType: $('#ev-type').value, reference: $('#ev-ref').value.trim(), summary: $('#ev-summary').value.trim() || null, confidence: Number($('#ev-conf').value), freshnessTtlSeconds: Number($('#ev-ttl').value) });
      closeModal(); await loadReality(); toast('Evidence recorded.');
    } catch (error) { toast(error.message); }
  };
  $('#ev-ref').focus();
}
async function realityPost(path, body, message) {
  try { await post(path, body); await loadReality(); toast(message); } catch (error) { toast(error.message); }
}

const REALITY_RECEIPT_KINDS = ['command', 'test', 'browser_run'];
const REALITY_RECEIPT_EVIDENCE_TYPES = {
  command: ['build_output', 'api_verification', 'runtime_health'],
  test: ['test_execution'],
  browser_run: ['browser_trace', 'browser_screenshot', 'synthetic_workflow'],
};
const REALITY_RECEIPT_CAVEAT = 'Owner-supplied local receipt — recorded, not independently verified; command was not run by this service.';
function realityReceiptEvidenceOptions(kind, selected = '') {
  return '<option value="">default for kind</option>' + (REALITY_RECEIPT_EVIDENCE_TYPES[kind] || []).map((t) => `<option value="${esc(t)}" ${t === selected ? 'selected' : ''}>${esc(t)}</option>`).join('');
}
function realityReceiptResultHtml(result) {
  const receipt = result?.receipt || {};
  const cap = result?.capability || null;
  const reasons = Array.isArray(receipt.staleReasons) ? receipt.staleReasons : [];
  return `<div class="card" style="margin-top:10px;">
    <div class="row"><span class="badge ${receipt.status === 'passed' ? 'green' : 'red'}">${esc(receipt.status || 'unknown')}</span><span class="badge neutral">${esc(receipt.kind || 'receipt')}</span><span class="badge neutral">exit ${esc(receipt.exitCode ?? '—')}</span>${result?.deduped ? '<span class="badge blue">already recorded — no duplicate evidence added</span>' : '<span class="badge neutral">new receipt</span>'}${receipt.stale ? '<span class="badge red">stale</span>' : '<span class="badge green">fresh</span>'}${receipt.incident ? `<span class="badge red">incident ${esc(receipt.incident.state || 'linked')}</span>` : ''}</div>
    <div class="small" style="margin-top:5px;">receipt <code>${esc(receipt.id || '—')}</code> · counts as evidence: ${receipt.countsAsEvidence ? 'yes' : 'no'} · evidence ${esc(receipt.evidenceId || 'none')}</div>
    ${reasons.length ? `<div class="small" style="margin-top:4px;">stale reasons: ${reasons.map((reason) => `<span class="badge orange">${esc(reason)}</span>`).join(' ')}</div>` : ''}
    ${cap ? `<div class="small" style="margin-top:4px;">Recomputed capability state: <strong>${esc(cap.state || '—')}</strong>${cap.verifiedState ? ' · verified from fresh evidence ' + esc(cap.verifiedState) : ''}${cap.freshness ? ` · fresh ${esc(cap.freshness.fresh)}/${esc(cap.freshness.total)}` : ''}</div>` : ''}
    <div class="muted small" style="margin-top:5px;">${esc(REALITY_RECEIPT_CAVEAT)}</div></div>`;
}
function collectRealityReceiptBody() {
  const kind = $('#rr-kind')?.value || 'command';
  if (!REALITY_RECEIPT_KINDS.includes(kind)) throw new Error('Receipt kind must be command, test or browser_run.');
  const command = ($('#rr-command')?.value || '').trim();
  if (!command) throw new Error('Command is required.');
  const exitRaw = ($('#rr-exit-code')?.value || '').trim();
  if (exitRaw === '') throw new Error('Exit code is required — it is never defaulted.');
  const exitCode = Number(exitRaw);
  if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255) throw new Error('Exit code must be an integer from 0 to 255.');
  const outputDigest = ($('#rr-digest')?.value || '').trim();
  if (!outputDigest) throw new Error('Output SHA-256 digest is required.');
  const outputExcerpt = ($('#rr-excerpt')?.value || '').trim();
  if (!outputExcerpt) throw new Error('Output excerpt is required. Redact secrets before saving.');
  const observedAt = ($('#rr-observed-at')?.value || '').trim();
  if (!observedAt) throw new Error('Observed at is required (ISO timestamp).');
  const freshnessTtlSeconds = Number(($('#rr-ttl')?.value || '').trim());
  if (!Number.isInteger(freshnessTtlSeconds) || freshnessTtlSeconds < 1 || freshnessTtlSeconds > 31536000) throw new Error('Freshness TTL must be an integer from 1 to 31536000 seconds.');
  const confidenceRaw = ($('#rr-confidence')?.value || '').trim();
  const confidence = Number(confidenceRaw);
  if (confidenceRaw === '' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw new Error('Confidence must be a finite number from 0 to 1.');
  const source = ($('#rr-prov-source')?.value || '').trim();
  const recordedBy = ($('#rr-prov-by')?.value || '').trim();
  if (!source) throw new Error('Provenance source is required.');
  if (!recordedBy) throw new Error('Recorded by is required.');
  const provenance = { source, recordedBy };
  const note = ($('#rr-prov-note')?.value || '').trim();
  if (note) provenance.note = note;
  const body = { projectId: state.projectId, kind, command, exitCode, outputDigest, outputExcerpt, observedAt, freshnessTtlSeconds, confidence, provenance };
  const revision = ($('#rr-source-revision')?.value || '').trim();
  if (revision) body.sourceRevision = revision;
  const environment = ($('#rr-environment')?.value || '').trim();
  if (environment) body.environment = environment;
  const dimension = $('#rr-dimension')?.value || '';
  if (dimension) body.dimension = dimension;
  const evidenceType = $('#rr-evidence-type')?.value || '';
  if (evidenceType) body.evidenceType = evidenceType;
  if (exitCode !== 0) {
    const incidentState = $('#rr-incident-state')?.value || '';
    if (incidentState) {
      if (!['degraded', 'regressed'].includes(incidentState)) throw new Error('Incident state must be degraded or regressed.');
      const incidentReason = ($('#rr-incident-reason')?.value || '').trim();
      if (!incidentReason) throw new Error('Incident reason is required when linking a failed receipt to an incident.');
      body.incident = { state: incidentState, reason: incidentReason };
    }
  }
  return body;
}
function openRealityReceiptModal(capId) {
  const cap = (state.realityCaps || []).find((c) => c.id === capId);
  if (!cap) { toast('Capability not found in the loaded project.'); return; }
  const kindOptions = REALITY_RECEIPT_KINDS.map((k) => `<option value="${k}">${k}</option>`).join('');
  const dimOptions = '<option value="">default for kind</option>' + REALITY_DIMENSIONS.map((d) => `<option value="${d}">${d}</option>`).join('');
  openWideModal(`<h2 id="v3-modal-title">Record local run receipt — ${esc(cap.name)}</h2>
    <p>${esc(REALITY_RECEIPT_CAVEAT)} Paste facts from your own terminal, test or browser run. No command is executed, no output is captured and no browser is launched by this service. Output may contain secrets — redact the excerpt before saving.</p>
    <div class="row"><div class="form-row" style="flex:1;"><label for="rr-kind">Kind</label><select class="select" id="rr-kind">${kindOptions}</select></div><div class="form-row" style="flex:1;"><label for="rr-evidence-type">Evidence type</label><select class="select" id="rr-evidence-type">${realityReceiptEvidenceOptions('command')}</select></div><div class="form-row" style="flex:1;"><label for="rr-dimension">Dimension</label><select class="select" id="rr-dimension">${dimOptions}</select></div></div>
    <div class="form-row"><label for="rr-command">Command (explicit, max 2000 chars)</label><input class="input" id="rr-command" maxlength="2000" placeholder="node --test test/qa.test.js" /></div>
    <div class="row"><div class="form-row" style="width:170px;"><label for="rr-exit-code">Exit code (required, 0–255)</label><input class="input" id="rr-exit-code" type="number" min="0" max="255" step="1" /></div><div class="form-row" style="flex:1;min-width:240px;"><label for="rr-observed-at">Observed at (ISO timestamp, required)</label><input class="input" id="rr-observed-at" placeholder="2026-12-21T10:00:00Z" /></div></div>
    <div class="form-row"><label for="rr-digest">Output SHA-256 digest (64 hex chars, optional sha256: prefix)</label><input class="input" id="rr-digest" maxlength="80" placeholder="sha256:…" /></div>
    <div class="form-row"><label for="rr-excerpt">Redacted output excerpt (max 4000 chars)</label><textarea class="input" id="rr-excerpt" rows="3" maxlength="4000"></textarea></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="rr-source-revision">Source revision (optional, defaults to capability)</label><input class="input" id="rr-source-revision" maxlength="200" value="${esc(cap.currentRevision || '')}" /></div><div class="form-row" style="flex:1;"><label for="rr-environment">Environment (optional, defaults to capability)</label><input class="input" id="rr-environment" maxlength="160" value="${esc(cap.environment || '')}" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="rr-ttl">Freshness TTL seconds (1–31536000)</label><input class="input" id="rr-ttl" type="number" min="1" max="31536000" step="1" value="604800" /></div><div class="form-row" style="flex:1;"><label for="rr-confidence">Confidence (0–1)</label><input class="input" id="rr-confidence" type="number" min="0" max="1" step="0.05" value="0.8" /></div></div>
    <div class="section-heading muted small">Provenance (owner supplied)</div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="rr-prov-source">Source (required)</label><input class="input" id="rr-prov-source" maxlength="160" placeholder="local-terminal / local-browser" /></div><div class="form-row" style="flex:1;"><label for="rr-prov-by">Recorded by (required)</label><input class="input" id="rr-prov-by" maxlength="160" placeholder="owner" /></div></div>
    <div class="form-row"><label for="rr-prov-note">Provenance note (optional)</label><input class="input" id="rr-prov-note" maxlength="1000" /></div>
    <div id="rr-incident-wrap" hidden><div class="section-heading muted small">Optional incident link (failed receipts only)</div><div class="row"><div class="form-row" style="flex:1;"><label for="rr-incident-state">Incident state</label><select class="select" id="rr-incident-state"><option value="">No incident link</option><option value="degraded">degraded</option><option value="regressed">regressed</option></select></div><div class="form-row" style="flex:2;"><label for="rr-incident-reason">Incident reason (required when linked)</label><input class="input" id="rr-incident-reason" maxlength="2000" /></div></div></div>
    <div class="muted small">A failed receipt never counts as passing evidence and never changes capability state unless you explicitly link an incident. Identical replays dedupe; changed values for the same run conflict and write nothing.</div>
    <div id="reality-receipt-result" role="region" aria-live="polite"></div>
    <div class="form-actions"><button class="btn" id="reality-receipt-cancel">Close</button><button class="btn ghost" id="reality-receipts-from-modal">View receipts</button><button class="btn primary" id="reality-receipt-save">Record receipt</button></div>`);
  const exitInput = $('#rr-exit-code');
  const syncIncident = () => { const wrap = $('#rr-incident-wrap'); if (!wrap) return; const raw = exitInput.value.trim(); wrap.hidden = raw === '' || Number(raw) === 0; };
  exitInput.oninput = syncIncident;
  $('#rr-kind').onchange = () => { const selected = $('#rr-evidence-type').value; $('#rr-evidence-type').innerHTML = realityReceiptEvidenceOptions($('#rr-kind').value, selected); };
  $('#reality-receipt-cancel').onclick = closeModal;
  $('#reality-receipts-from-modal').onclick = () => openRealityReceiptsModal(capId);
  $('#reality-receipt-save').onclick = async () => {
    const resultEl = $('#reality-receipt-result');
    try {
      const body = collectRealityReceiptBody();
      const r = await post(`/api/v1/reality/capabilities/${encodeURIComponent(capId)}/receipts`, body);
      if (resultEl) resultEl.innerHTML = realityReceiptResultHtml(r);
      toast(r.deduped ? 'Receipt already recorded — no duplicate evidence added.' : `Local receipt recorded (${r.receipt?.status || 'saved'}).`);
      await loadReality();
    } catch (error) {
      if (resultEl) resultEl.innerHTML = `<div class="card" style="margin-top:10px;"><span class="badge red">Receipt not recorded</span> <span class="small">${esc(error.message)}</span></div>`;
      toast(error.message);
    }
  };
  $('#rr-command').focus();
}
async function openRealityReceiptsModal(capId, filters = {}) {
  const cap = (state.realityCaps || []).find((c) => c.id === capId);
  const status = ['passed', 'failed'].includes(filters.status) ? filters.status : '';
  const incidentLinked = Boolean(filters.incidentLinked);
  const q = new URLSearchParams();
  if (state.projectId) q.set('projectId', state.projectId);
  if (status) q.set('status', status);
  if (incidentLinked) q.set('incidentLinked', '1');
  let data = null; let loadError = '';
  try { data = await api(`/api/v1/reality/capabilities/${encodeURIComponent(capId)}/receipts?${q.toString()}`); }
  catch (error) { loadError = error.message || 'Receipts unavailable'; }
  const receipts = Array.isArray(data?.receipts) ? data.receipts : [];
  const rows = receipts.map((r) => {
    const reasons = Array.isArray(r.staleReasons) ? r.staleReasons : [];
    const prov = r.provenance || {};
    return `<tr>
      <td>${esc(r.kind)}</td>
      <td><span class="badge ${r.status === 'passed' ? 'green' : 'red'}">${esc(r.status)}</span><div class="muted small">${r.countsAsEvidence ? 'counts as evidence' : 'not evidence'}${r.evidenceId ? ' · ' + esc(r.evidenceId) : ''}</div></td>
      <td>${esc(r.exitCode)}</td>
      <td><code>${esc(r.command)}</code></td>
      <td>${esc(fmtTime(r.observedAt))}</td>
      <td><code style="word-break:break-all;font-size:11px;">${esc(r.outputDigest)}</code></td>
      <td>${esc(prov.source || '—')}<div class="muted small">by ${esc(prov.recordedBy || '—')}${prov.note ? ' · ' + esc(prov.note) : ''}</div></td>
      <td>${r.stale ? '<span class="badge red">stale</span>' : '<span class="badge green">fresh</span>'}<div class="muted small">TTL ${esc(r.freshnessTtlSeconds ?? '—')}s · expires ${esc(r.expiresAt ? fmtTime(r.expiresAt) : '—')}</div>${reasons.map((x) => `<span class="badge orange">${esc(x)}</span>`).join(' ')}</td>
      <td>${r.incident ? `<span class="badge red">${esc(r.incident.state || 'incident')}</span><div class="muted small">${esc(r.incident.reason || '')}</div>` : '—'}</td>
    </tr>`;
  }).join('');
  const excerptList = receipts.map((r) => `<details style="margin-top:5px;"><summary class="small muted">${esc(r.id)} · ${esc(r.kind)} · exit ${esc(r.exitCode)}</summary><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;overflow:auto;">${esc(r.outputExcerpt || '')}</pre><div class="muted small">source revision ${esc(r.sourceRevision || '—')} · environment ${esc(r.environment || '—')}</div></details>`).join('');
  openWideModal(`<h2 id="v3-modal-title">Local run receipts — ${esc(cap?.name || capId)}</h2>
    <p>${esc(REALITY_RECEIPT_CAVEAT)} Read-only history of owner-recorded local runs, including failed receipts (failed receipts are never passing evidence).</p>
    <div class="row" style="align-items:flex-end;">
      <div class="form-row" style="width:180px;"><label for="reality-receipts-status">Status filter</label><select class="select" id="reality-receipts-status"><option value="" ${status === '' ? 'selected' : ''}>all statuses</option><option value="passed" ${status === 'passed' ? 'selected' : ''}>passed</option><option value="failed" ${status === 'failed' ? 'selected' : ''}>failed</option></select></div>
      <label class="small muted"><input type="checkbox" id="reality-receipts-incident" ${incidentLinked ? 'checked' : ''}/> incident-linked only</label>
      <button class="btn small" id="reality-receipts-apply">Apply filters</button>
      <button class="btn small ghost" id="reality-receipts-new">Record receipt…</button>
    </div>
    ${loadError ? `<div class="card" style="margin-top:8px;"><span class="badge red">Receipts unavailable</span> <span class="small">${esc(loadError)}</span></div>` : receipts.length ? `<div style="overflow-x:auto;margin-top:8px;"><table class="cmp"><thead><tr><th>Kind</th><th>Status</th><th>Exit</th><th>Command</th><th>Observed</th><th>Digest</th><th>Provenance</th><th>TTL / stale</th><th>Incident</th></tr></thead><tbody>${rows}</tbody></table></div>${excerptList ? `<details style="margin-top:8px;"><summary class="small muted">Escaped excerpts (${receipts.length})</summary>${excerptList}</details>` : ''}` : '<div class="empty"><h3>No local receipts recorded for this capability</h3><p>Record a receipt from your own local command, test or browser run. A filter with no matches also shows this empty state.</p></div>'}
    <div class="form-actions"><button class="btn primary" id="reality-receipts-close">Close</button></div>`);
  $('#reality-receipts-close').onclick = closeModal;
  $('#reality-receipts-new').onclick = () => openRealityReceiptModal(capId);
  $('#reality-receipts-apply').onclick = () => openRealityReceiptsModal(capId, { status: $('#reality-receipts-status')?.value || '', incidentLinked: Boolean($('#reality-receipts-incident')?.checked) });
}

async function loadAutopilot() {
  if (!state.projectId) { $('#v3-view').innerHTML = '<div class="view-inner"><div class="empty"><h3>Select a project</h3><p>Prompt Autopilot analyses canonical prompt requirements and acceptance criteria inside one explicit project.</p></div></div>'; return; }
  const data = await api('/api/v1/autopilot/runs?projectId=' + encodeURIComponent(state.projectId));
  const runs = data.runs || [];
  state.autopilotRuns = runs;
  const audits = await Promise.all(runs.map(async (r) => {
    const [executions, steps] = await Promise.all([
      api(`/api/v1/autopilot/runs/${encodeURIComponent(r.id)}/executions?limit=10`).catch(() => null),
      api(`/api/v1/autopilot/runs/${encodeURIComponent(r.id)}/steps?limit=100`).catch(() => null),
    ]);
    return { runId: r.id, executions, steps };
  }));
  const auditsByRun = new Map(audits.map((a) => [a.runId, a]));
  const cards = runs.length ? runs.map((r) => `<div class="card" style="margin-bottom:10px;">
      <div class="row"><span class="status st-${r.status === 'verified' ? 'done' : r.status === 'stopped' ? 'blocked' : 'in_progress'}">${esc(r.status)}</span><strong>${esc(r.scope)} scope</strong><span class="growth muted small">cycle ${r.cycle} · gaps ${r.gapCount} · open ${r.openGapCount} · max cycles ${r.config.maxCorrectionCycles} · max ${r.config.maxDurationMinutes}min · max spend $${r.config.maxSpendUsd}</span></div>
      <div class="muted small" style="margin-top:5px;">${r.stoppedReason ? `Stopped: ${esc(r.stoppedReason)}` : `Required improvement ${r.config.requiredImprovementPercent}% · repeated failure threshold ${r.config.repeatedFailureThreshold}`}</div>
      ${r.gaps.map((g) => `<div class="criterion" style="margin-top:7px;"><div class="criterion-main"><div class="criterion-title">${esc(g.description)}</div><div class="criterion-evidence">${esc(g.sourceType)} · ${esc(g.requirementKey || g.sourceId)} · ${esc(g.gapType)} · ${esc(g.status)}${g.evidence ? ' · evidence: ' + esc(g.evidence) : ''}</div></div><span class="badge ${['failed','blocked','high','critical'].includes(g.severity) ? 'red' : 'orange'}">${esc(g.severity)}</span><div class="row" style="margin-top:5px;">${g.correctivePromptId ? `<button class="btn small ghost" data-open-progress="${esc(g.correctivePromptId)}">Open corrective prompt</button>` : ''}${['verified','dismissed'].includes(g.status) || r.status === 'stopped' ? '' : `<button class="btn small" data-autopilot-gap-verify="${esc(g.id)}">Verify…</button><button class="btn small ghost" data-autopilot-gap-dismiss="${esc(g.id)}">Dismiss</button>`}</div></div>`).join('') || '<div class="muted small" style="margin-top:6px;">No gaps detected in this analysis.</div>'}
      ${r.status === 'stopped' ? '' : `<div class="row" style="margin-top:8px;"><button class="btn small ghost" data-autopilot-plan="${esc(r.id)}">View bounded plan</button><button class="btn small ghost" data-autopilot-stop="${esc(r.id)}">Stop run…</button></div>`}
      ${autopilotAuditHtml(r, auditsByRun.get(r.id))}
    </div>`).join('') : '<div class="empty"><h3>No gap analyses yet</h3><p>Analyze the project to compare original prompt requirements and acceptance criteria with recorded evidence. Autopilot flags gaps and prepares a bounded plan; it does not silently execute corrections in this slice.</p></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Prompt Autopilot</h2><p>Evidence-based gap detection and bounded corrective planning. No additional spending; execution is plan-only until approved.</p></div><button class="btn primary" data-autopilot-analyze>Analyze project</button></div>${cards}</div>`;
}
async function autopilotGap(id, body, msg) {
  try { await patch('/api/v1/autopilot/gaps/' + encodeURIComponent(id), body); await loadAutopilot(); toast(msg); } catch (error) { toast(error.message); }
}

function autopilotDecisionOutcomeBadge(outcome) {
  const cls = outcome === 'queued' ? 'green' : outcome === 'preview' ? 'blue' : outcome === 'failed' ? 'red' : outcome === 'skipped' ? 'neutral' : 'orange';
  return `<span class="badge ${cls}">${esc(outcome || 'unknown')}</span>`;
}
function renderAutopilotExecutionResultHtml(r) {
  if (!r) return '';
  const counts = r.counts || {};
  const budget = r.budget || {};
  const decisions = Array.isArray(r.decisions) ? r.decisions : [];
  const guards = Array.isArray(r.guarantees) ? r.guarantees : [];
  const rows = decisions.map((d) => `<tr>
      <td><code>${esc(d.gapId || '—')}</code></td>
      <td>${autopilotDecisionOutcomeBadge(d.outcome)}</td>
      <td>${esc(d.reasonCode || '—')}${d.reason ? `<div class="muted small">${esc(d.reason)}</div>` : ''}${d.error ? `<div class="muted small" style="color:var(--red);">${esc(d.error)}</div>` : ''}</td>
      <td>${esc(d.severity || '—')} · ${esc(d.gapType || '—')}</td>
      <td>${esc(d.promptId || '—')}</td>
    </tr>`).join('');
  return `<div class="card" style="margin-top:10px;">
    <div class="row"><span class="badge ${r.status === 'completed' ? 'green' : r.status === 'failed' ? 'red' : 'orange'}">${esc(r.status || 'unknown')}</span><span class="badge ${r.dryRun ? 'blue' : 'neutral'}">${r.dryRun ? 'dry run — nothing queued or written' : 'queue requested'}</span><code>${esc(r.executionId || '—')}</code></div>
    <div class="muted small" style="margin-top:5px;">examined ${esc(counts.examined ?? 0)} · queued ${esc(counts.queued ?? 0)} · previewed ${esc(counts.previewed ?? 0)} · skipped ${esc(counts.skipped ?? 0)} · failed ${esc(counts.failed ?? 0)} · already queued ${esc(counts.alreadyQueued ?? 0)}</div>
    ${budget.maxCorrectionCycles != null ? `<div class="muted small" style="margin-top:3px;">cycle budget max ${esc(budget.maxCorrectionCycles)} · already queued ${esc(budget.alreadyQueued ?? 0)} · remaining ${esc(budget.remainingCorrectionCycles ?? 0)} · max steps ${esc(budget.maxSteps ?? '—')} · max duration ${esc(budget.maxDurationMinutes ?? '—')}min${budget.durationDeadline ? ' · window ends ' + esc(fmtTime(budget.durationDeadline)) : ''}</div>` : ''}
    ${decisions.length ? `<div style="overflow-x:auto;margin-top:7px;"><table class="cmp"><thead><tr><th>Gap</th><th>Outcome</th><th>Reason code / detail</th><th>Severity · gap type</th><th>Prompt</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="muted small" style="margin-top:6px;">No decisions were returned.</div>'}
    <div class="muted small" style="margin-top:6px;">${r.dryRun ? 'Dry run preview — no prompt was queued, no gap was linked and no execution audit row was written.' : 'Queued read-only plan prompts only (mode=plan, $0). No work item, code change, automatic remediation or automatic verification is performed. If no local conversational model is attached, a queued prompt settles as waiting at $0.'}</div>
    ${guards.length ? `<div class="muted small" style="margin-top:3px;">Guarantees: ${guards.map((g) => esc(g)).join(' · ')}</div>` : ''}
    ${r.error ? `<div class="small" style="margin-top:5px;color:var(--red);">${esc(r.error)}</div>` : ''}
  </div>`;
}
function autopilotAuditHtml(run, audit) {
  const openGaps = (run.gaps || []).filter((g) => g.status === 'open');
  const executions = Array.isArray(audit?.executions?.executions) ? audit.executions.executions : null;
  const steps = Array.isArray(audit?.steps?.steps) ? audit.steps.steps : null;
  const execHtml = executions === null ? '<div class="muted small">Execution audit unavailable on this runtime.</div>' : executions.length ? executions.map((e) => `<details style="margin-top:5px;"><summary class="small muted"><span class="badge ${e.status === 'completed' ? 'green' : e.status === 'failed' ? 'red' : 'orange'}">${esc(e.status || 'execution')}</span> ${e.dryRun ? 'dry run' : 'recorded execution'} · ${esc(fmtTime(e.ts))} · queued ${esc(e.counts?.queued ?? 0)} · skipped ${esc(e.counts?.skipped ?? 0)} · failed ${esc(e.counts?.failed ?? 0)}</summary>${renderAutopilotExecutionResultHtml(e)}</details>`).join('') : '<div class="muted small">No execution audit rows recorded yet.</div>';
  const stepHtml = steps === null ? '<div class="muted small">Step audit unavailable on this runtime.</div>' : steps.length ? steps.map((s) => `<div class="muted small" style="margin-top:4px;"><span class="badge ${s.outcome === 'queued' ? 'green' : ['failed','cancelled'].includes(s.outcome) ? 'red' : 'orange'}">${esc(s.outcome || 'step')}</span> <code>${esc(s.gapId || '—')}</code> · ${esc(s.reasonCode || '—')}${s.promptId ? ` · prompt <code>${esc(s.promptId)}</code>` : ''}${s.promptStatus ? ' · ' + esc(s.promptStatus) : ''}${s.promptMode ? ' · ' + esc(s.promptMode) : ''}${s.error ? ' · ' + esc(s.error) : ''}${s.queuedAt || s.failedAt || s.cancelledAt ? ' · ' + esc(fmtTime(s.queuedAt || s.failedAt || s.cancelledAt)) : ''}${s.promptId ? ` <button class="btn small ghost" data-open-progress="${esc(s.promptId)}">Open prompt</button>` : ''}</div>`).join('') : '<div class="muted small">No queued, failed or cancelled step audits yet.</div>';
  const canQueue = openGaps.length > 0 && !['stopped', 'verified'].includes(run.status);
  return `<div class="card" style="margin-top:8px;box-shadow:none;"><div class="row"><strong>Owner-authorized corrective queue</strong><span class="badge green">read-only plan · $0</span><span class="badge neutral">owner identity bound server-side</span><span class="badge neutral">max cycles ${esc(run.config?.maxCorrectionCycles ?? '—')}</span><span class="badge neutral">max ${esc(run.config?.maxDurationMinutes ?? '—')}min</span></div>
    <div class="muted small" style="margin-top:4px;">Select open gaps explicitly, dry-run preview the gates, then queue read-only plan prompts. Owner authorization is bound by the route — this client never sends an owner id. Queued prompts are mode=plan at $0; they never edit code, create a work item, run automatic remediation or auto-verify.</div>
    ${canQueue ? `<div class="row" style="margin-top:6px;"><button class="btn small primary" data-autopilot-queue="${esc(run.id)}">Queue corrective plans…</button><span class="muted small">${openGaps.length} open gap(s) selectable</span></div>` : `<div class="muted small" style="margin-top:6px;">${['stopped', 'verified'].includes(run.status) ? `Run is ${esc(run.status)} — no corrective plans can be queued.` : 'No open gaps are available for queueing.'}</div>`}
    <details style="margin-top:7px;"><summary class="small muted">Execution audit (${executions === null ? 'unavailable' : executions.length})</summary>${execHtml}</details>
    <details style="margin-top:5px;"><summary class="small muted">Steps audit (${steps === null ? 'unavailable' : steps.length})</summary>${stepHtml}</details>
  </div>`;
}
async function openAutopilotQueueModal(runId) {
  if (!state.projectId) { toast('Select an explicit project first.'); return; }
  let run = (state.autopilotRuns || []).find((r) => r.id === runId) || null;
  try { const fresh = await api('/api/v1/autopilot/runs/' + encodeURIComponent(runId)); if (fresh && fresh.id) run = fresh; } catch { /* the loaded run is enough to open the modal */ }
  if (!run) { toast('Autopilot run not found.'); return; }
  const openGaps = (run.gaps || []).filter((g) => g.status === 'open');
  const config = run.config || {};
  const linked = (run.gaps || []).filter((g) => g.correctivePromptId).length;
  const gapRows = openGaps.map((g) => `<label class="card" style="display:block;padding:10px;margin-bottom:7px;box-shadow:none;">
      <div class="row"><input type="checkbox" class="autopilot-exec-gap" data-autopilot-exec-gap="${esc(g.id)}" /> <span class="badge ${['critical','high'].includes(g.severity) ? 'red' : 'orange'}">${esc(g.severity)}</span><strong style="flex:1;">${esc(g.description)}</strong></div>
      <div class="muted small" style="margin-top:4px;">${esc(g.gapType || 'gap')} · source ${esc(g.sourceType || '—')} ${esc(g.sourceId || '—')}${g.requirementKey ? ' · requirement ' + esc(g.requirementKey) : ''}</div>
      <div class="muted small" style="margin-top:3px;">Evidence: ${g.evidence ? esc(g.evidence) : 'none recorded'}${g.correctivePromptId ? ' · already linked prompt ' + esc(g.correctivePromptId) : ''}</div>
    </label>`).join('');
  openWideModal(`<h2 id="v3-modal-title">Queue corrective plans — read-only, $0</h2>
    <p>Owner-authorized gap selection only. Choose open gaps explicitly, preview gates with a dry run, then queue bounded corrective <strong>plan</strong> prompts. The route binds the owner identity server-side; this form never sends an owner or actor id. No code is changed, no work item is created and nothing is auto-remediated or auto-verified.</p>
    <div class="card" style="box-shadow:none;"><div class="row"><span class="badge neutral">cycle budget ${esc(config.maxCorrectionCycles ?? '—')}</span><span class="badge neutral">duration ${esc(config.maxDurationMinutes ?? '—')}min</span><span class="badge green">max spend $0</span><span class="badge neutral">already linked ${esc(linked)}</span><span class="muted small">run ${esc(run.id)} · ${esc(fmtTime(run.createdAt))}</span></div><div class="muted small" style="margin-top:4px;">Budget counted by the service: total autopilot prompts per run are capped by max cycles; the duration deadline only blocks new queueing. A dry run counts previews against maxSteps and projected cycles but writes nothing.</div></div>
    <div class="section-heading muted small" style="margin-top:8px;">Open gaps — choose at least one</div>
    <div style="max-height:34vh;overflow:auto;">${gapRows || '<div class="empty" style="padding:12px;"><p>No open gaps are available to queue.</p></div>'}</div>
    <div class="row" style="margin-top:8px;align-items:flex-end;"><div class="form-row" style="width:220px;"><label for="autopilot-exec-max-steps">Max steps this invocation (0–10)</label><input class="input" id="autopilot-exec-max-steps" type="number" min="0" max="10" step="1" placeholder="remaining cycle budget" /></div><div class="muted small" style="flex:1;min-width:200px;">0 previews or queues nothing. Blank uses the remaining maxCorrectionCycles (at most 10).</div></div>
    <div id="autopilot-exec-result" role="region" aria-live="polite"></div>
    <div class="form-actions"><button class="btn" id="autopilot-exec-close">Close</button><button class="btn" id="autopilot-exec-dry-run" ${openGaps.length ? '' : 'disabled'}>Dry run preview</button><button class="btn primary" id="autopilot-exec-run" ${openGaps.length ? '' : 'disabled'}>Queue selected plans</button></div>`);
  $('#autopilot-exec-close').onclick = closeModal;
  $('#autopilot-exec-dry-run').onclick = () => runAutopilotExecute(runId, true);
  $('#autopilot-exec-run').onclick = () => runAutopilotExecute(runId, false);
}
function collectAutopilotExecuteBody(dryRun) {
  if (!state.projectId) throw new Error('Select an explicit project first.');
  const authorizedGapIds = Array.from(document.querySelectorAll('[data-autopilot-exec-gap]:checked')).map((el) => el.dataset.autopilotExecGap);
  if (!authorizedGapIds.length) throw new Error('Select at least one open gap to authorize.');
  const body = { authorizedGapIds, dryRun: Boolean(dryRun), projectId: state.projectId };
  const maxRaw = ($('#autopilot-exec-max-steps')?.value || '').trim();
  if (maxRaw !== '') {
    const maxSteps = Number(maxRaw);
    if (!Number.isInteger(maxSteps) || maxSteps < 0 || maxSteps > 10) throw new Error('Max steps must be an integer from 0 to 10, or blank.');
    body.maxSteps = maxSteps;
  }
  return body;
}
async function runAutopilotExecute(runId, dryRun) {
  const resultEl = $('#autopilot-exec-result');
  try {
    const body = collectAutopilotExecuteBody(dryRun);
    const r = await post(`/api/v1/autopilot/runs/${encodeURIComponent(runId)}/execute`, body);
    if (resultEl) resultEl.innerHTML = renderAutopilotExecutionResultHtml(r);
    const counts = r.counts || {};
    toast(`${dryRun ? 'Dry-run preview' : 'Corrective plan queue'}: ${counts.queued ?? 0} queued, ${counts.previewed ?? 0} previewed, ${counts.skipped ?? 0} skipped, ${counts.failed ?? 0} failed.`);
    if (!dryRun) await loadAutopilot();
  } catch (error) {
    if (resultEl) resultEl.innerHTML = `<div class="card" style="margin-top:10px;"><span class="badge red">Queue action blocked</span> <span class="small">${esc(error.message)}</span></div>`;
    toast(error.message);
  }
}

async function loadHandoffs() {
  const data = await api('/api/v1/context-handoffs' + projectQuery());
  const items = data.handoffs || [];
  const cards = items.length ? await Promise.all(items.map(async (h) => {
    let pkg = null; try { pkg = (await api('/api/v1/context-handoffs/' + encodeURIComponent(h.id))).package; } catch { /* metadata remains */ }
    return `<div class="card" style="margin-bottom:9px;">
      <div class="row"><span class="status st-${h.status === 'claimed' ? 'in_progress' : h.status === 'revoked' ? 'blocked' : 'done'}">${esc(h.status)}</span><strong>${esc(h.objective)}</strong><span class="growth muted small">v${h.version} · ${esc(h.dataClassification)}</span></div>
      <div class="muted small" style="margin-top:5px;"><strong>Target agent:</strong> ${esc(h.targetAgent || 'any eligible agent')} · <strong>Provider:</strong> ${esc(h.targetProvider || 'not specified')} · <strong>Budget:</strong> ${esc(JSON.stringify(h.resourceBudget))}</div>
      <div class="muted small" style="margin-top:4px;"><strong>Exclusions:</strong> ${esc(h.exclusions || 'None recorded')} · <strong>Hash:</strong> <code>${esc(String(h.packageHash).slice(0, 12))}…</code> · <strong>Created:</strong> ${esc(fmtTime(h.createdAt))}</div>
      ${h.revokedReason ? `<div class="muted small" style="margin-top:4px;color:#ef4444;"><strong>Revoked:</strong> ${esc(h.revokedReason)}</div>` : ''}
      <div class="muted small" style="margin-top:4px;"><strong>Context transfers only — permissions are not granted.</strong> Receiver must be separately authorized.</div>
      ${pkg ? `<details style="margin-top:7px;"><summary class="small muted">Inspect portable package (v${h.version})</summary><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:320px;overflow:auto;">${esc(JSON.stringify({ objective: pkg.objective, ownerInstructions: pkg.ownerInstructions, outstandingWork: pkg.outstandingWork, nextRecommendedAction: pkg.nextRecommendedAction, permissions: pkg.permissions, excludedByPolicy: pkg.excludedByPolicy, resourceBudget: pkg.resourceBudget }, null, 2))}</pre></details>` : ''}
      <div class="row" style="margin-top:9px;">${h.status === 'ready' ? `<button class="btn small primary" data-handoff-claim="${esc(h.id)}">Claim ownership</button>` : ''}<button class="btn small" data-handoff-verify="${esc(h.id)}">Verify hash</button>${h.status !== 'revoked' ? `<button class="btn small ghost" data-handoff-revoke="${esc(h.id)}">Revoke…</button>` : ''}</div>
    </div>`;
  })).then((x) => x.join('')) : '<div class="empty"><h3>No context handoffs yet</h3><p>Create a versioned handoff package to continue authorized work with another qualified agent. Context transfers only; the receiver must be separately authorized.</p></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Context Handoff</h2><p>Portable, versioned context with explicit exclusions and hash verification. Independent from the existing provider handoff workflow.</p></div><button class="btn primary" data-handoff-new>＋ New handoff</button></div>${cards}</div>`;
}
async function openHandoffModal() {
  if (!state.projectId) { toast('Select an explicit project first.'); return; }
  let runs = []; try { runs = (await api('/api/v1/prompts' + projectQuery())).runs || []; } catch { /* optional prompt link */ }
  openModal(`<h2 id="v3-modal-title">New context handoff</h2><p>Builds a versioned package from canonical project records only. Hidden reasoning, secrets, unrelated projects and unauthorized history are excluded; permissions are not transferred.</p>
    <div class="form-row"><label for="ho-prompt">Prompt (optional)</label><select class="select" id="ho-prompt"><option value="">Project-level handoff</option>${runs.map((r) => `<option value="${esc(r.id)}">${esc(r.title || r.prompt_text.slice(0, 80))} · ${esc(r.status)}</option>`).join('')}</select></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="ho-agent">Target agent (optional reservation)</label><input class="input" id="ho-agent" placeholder="deepseek" maxlength="160" /></div><div class="form-row" style="flex:1;"><label for="ho-provider">Target provider (optional)</label><input class="input" id="ho-provider" placeholder="deepseek" maxlength="160" /></div></div>
    <div class="form-row"><label for="ho-class">Data classification</label><select class="select" id="ho-class"><option value="project_confidential">project_confidential</option><option value="project_internal">project_internal</option><option value="local_only">local_only</option></select></div>
    <div class="form-row"><label for="ho-exclusions">Explicit exclusions</label><input class="input" id="ho-exclusions" placeholder="Production operations, unrelated projects…" /></div>
    <div class="muted small">Additional spending is fixed at $0 for this handoff.</div>
    <div class="form-actions"><button class="btn" id="ho-cancel">Cancel</button><button class="btn primary" id="ho-save">Create handoff v+1</button></div>`);
  $('#ho-cancel').onclick = closeModal;
  $('#ho-save').onclick = async () => {
    try {
      await post('/api/v1/context-handoffs', { projectId: state.projectId, promptId: $('#ho-prompt').value || null, targetAgent: $('#ho-agent').value.trim() || null, targetProvider: $('#ho-provider').value.trim() || null, dataClassification: $('#ho-class').value, exclusions: $('#ho-exclusions').value.trim() || null, resourceBudget: { maxSpendUsd: 0 } });
      closeModal(); await loadHandoffs(); toast('Versioned handoff package created.');
    } catch (error) { toast(error.message); }
  };
  $('#ho-prompt').focus();
}

const MEMORY_SCOPES = ['personal','global_engineering','organization','workspace','project','repository','agent','role','conversation','temporary_session'];
const MEMORY_KINDS = ['explicit_owner_instruction','approved_preference','inferred_preference','historical_observation','temporary_context'];
async function loadMemory() {
  const [data, summary] = await Promise.all([api('/api/v1/memory?includeDeleted=1'), api('/api/v1/memory/summary')]);
  const memories = await Promise.all((data.memories || []).map(async (m) => { try { return await api('/api/v1/memory/' + encodeURIComponent(m.id)); } catch { return m; } }));
  state.memories = memories;
  const cards = memories.length ? memories.map((m) => `<div class="card" style="margin-bottom:9px;">
      <div class="row">${m.pinned ? '<span title="Pinned">📌</span>' : ''}<span class="status st-${m.status === 'approved' ? 'done' : m.status === 'proposed' ? 'in_progress' : m.status === 'rejected' ? 'blocked' : 'pending'}">${esc(m.status)}</span><span class="badge neutral">${esc(m.scope)}</span><span class="badge neutral">${esc(m.kind)}</span><strong style="flex:1;">${esc(m.title)}</strong>${m.projectId ? `<span class="muted small">${esc(m.projectId)}</span>` : '<span class="muted small">global / owner</span>'}</div>
      <p style="margin:7px 0 5px;font-size:13px;">${esc(m.content)}</p>
      <div class="muted small"><strong>Source:</strong> ${esc(m.source || 'owner')}${m.sourceRef ? ' · ' + esc(m.sourceRef) : ''}${m.expiresAt ? ' · expires ' + esc(fmtTime(m.expiresAt)) : ''} · updated ${esc(fmtTime(m.updatedAt))}</div>
      ${m.rejectionReason ? `<div class="muted small" style="color:#ef4444;"><strong>Rejected:</strong> ${esc(m.rejectionReason)}</div>` : ''}
      <details style="margin-top:7px;"><summary class="small muted">Why this applies / version history (${m.versions?.length ?? 0})</summary><div class="muted small" style="margin-top:5px;">${m.status === 'approved' ? 'Approved memory applies only in its declared scope. Project resolution includes project-scoped memories plus explicit global_engineering standards; personal memories are not automatically exposed to projects.' : 'Proposed/rejected/expired/deleted memory is not applied as policy.'}</div>${(m.versions || []).map((v) => `<div class="muted small" style="margin-top:4px;"><strong>v${v.version} · ${esc(v.status)}</strong> · ${esc(v.changedBy)}${v.changeReason ? ' — ' + esc(v.changeReason) : ''} · ${esc(fmtTime(v.createdAt))}</div>`).join('')}</details>
      <div class="row" style="margin-top:9px;">${m.status === 'proposed' ? `<button class="btn small primary" data-memory-approve="${esc(m.id)}">Approve</button><button class="btn small" data-memory-reject="${esc(m.id)}">Reject…</button>` : ''}${m.status !== 'deleted' ? `<button class="btn small" data-memory-pin="${esc(m.id)}">${m.pinned ? 'Unpin' : 'Pin'}</button>` : ''}${m.status !== 'deleted' ? `<button class="btn small ghost" data-memory-delete="${esc(m.id)}">Delete</button>` : ''}</div>
    </div>`).join('') : '<div class="empty"><h3>No saved memories</h3><p>Explicit owner instructions and approved preferences live here with their scope and source. Inferred observations stay proposed until you approve them.</p></div>';
  const status = summary.byStatus || {};
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Memory</h2><p>Owner-controlled preferences. Approve, reject, pin, edit or delete; history is append-only. Only approved memory in its declared scope applies.</p></div><div class="row"><button class="btn" data-memory-import-open>Import bundle…</button><button class="btn primary" data-memory-new>＋ New memory</button></div></div>
    <div class="card" style="margin-bottom:9px;">
      <div class="section-heading muted small" style="margin:0 0 6px;">Portable memory bundle — export</div>
      <div class="row" style="align-items:flex-end;">
        <div class="form-row" style="margin:0;min-width:220px;"><label for="memory-export-scope">Export scope</label><select class="select" id="memory-export-scope"><option value="all">All accessible memory</option><option value="project" ${state.projectId ? '' : 'disabled'}>Current project only${state.projectId ? ' — ' + esc(state.projects.find((p) => p.id === state.projectId)?.name || state.projectId) : ''}</option></select></div>
        <label class="small muted"><input type="checkbox" id="memory-export-deleted" /> include deleted tombstones</label>
        <button class="btn small" data-memory-export>Export bundle</button>
      </div>
      <div class="muted small" style="margin-top:5px;">Versioned plaintext JSON download. The SHA-256 digest detects accidental corruption or edits only — it is not an authenticity signature or proof of approval. Deleted entries are excluded unless you include tombstones.</div>
      <div class="section-heading muted small" style="margin:10px 0 6px;">Lexical retrieval</div>
      <div class="row" style="align-items:flex-end;">
        <div class="form-row" style="margin:0;flex:1;min-width:220px;"><label for="memory-search-q">Search approved memory in the active project (optional query)</label><input class="input" id="memory-search-q" maxlength="500" placeholder="e.g. verification evidence" /></div>
        <div class="form-row" style="margin:0;width:110px;"><label for="memory-search-limit">Limit (1–50)</label><input class="input" id="memory-search-limit" type="number" min="1" max="50" step="1" value="20" /></div>
        <button class="btn small" data-memory-search>Search</button>
      </div>
      <div class="muted small" style="margin-top:5px;">Lexical only — no semantic/embedding search. Matches whole tokens from approved memory visible in the active project (project scope plus global_engineering); other projects, personal scope and proposed/rejected/expired entries are excluded.</div>
      <div id="memory-search-result" role="region" aria-live="polite" style="margin-top:7px;"></div>
    </div>
    <div class="filters"><span class="chip active">All <span class="n">${summary.total}</span></span><span class="chip">Approved <span class="n">${status.approved ?? 0}</span></span><span class="chip">Proposed <span class="n">${status.proposed ?? 0}</span></span><span class="chip">Pinned <span class="n">${summary.pinned ?? 0}</span></span><span class="chip">Expired <span class="n">${status.expired ?? 0}</span></span></div>
    ${cards}</div>`;
}
function openMemoryModal() {
  openModal(`<h2 id="v3-modal-title">New memory</h2><p>Explicit owner instructions/preferences are approved immediately; inferred/historical entries are proposed until you approve them. Temporary context requires an expiry.</p>
    <div class="form-row"><label for="mem-title">Title</label><input class="input" id="mem-title" placeholder="Require independent verification" maxlength="240" /></div>
    <div class="form-row"><label for="mem-content">Memory content</label><textarea class="input" id="mem-content" rows="3" placeholder="Prefer enterprise-quality engineering and evidence-based completion."></textarea></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mem-scope">Scope</label><select class="select" id="mem-scope">${MEMORY_SCOPES.map((x) => `<option value="${x}" ${x === 'project' && state.projectId ? 'selected' : ''}>${x}</option>`).join('')}</select></div><div class="form-row" style="flex:1;"><label for="mem-kind">Kind</label><select class="select" id="mem-kind">${MEMORY_KINDS.map((x) => `<option value="${x}">${x}</option>`).join('')}</select></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mem-source">Source (optional)</label><input class="input" id="mem-source" placeholder="owner / observation" maxlength="240" /></div><div class="form-row" style="flex:1;"><label for="mem-expiry">Expiry (optional ISO time)</label><input class="input" id="mem-expiry" placeholder="2026-12-22T00:00:00Z" /></div></div>
    <label class="small muted"><input type="checkbox" id="mem-pinned" /> Pin this memory</label>
    <div class="form-actions"><button class="btn" id="mem-cancel">Cancel</button><button class="btn primary" id="mem-save">Save memory</button></div>`);
  $('#mem-cancel').onclick = closeModal;
  $('#mem-save').onclick = async () => {
    const scope = $('#mem-scope').value;
    if (scope === 'project' && !state.projectId) { toast('Select an explicit project first for project-scoped memory.'); return; }
    const body = { scope, title: $('#mem-title').value.trim(), content: $('#mem-content').value.trim(), kind: $('#mem-kind').value, source: $('#mem-source').value.trim() || null, pinned: $('#mem-pinned').checked, expiresAt: $('#mem-expiry').value.trim() || null, projectId: ['personal','global_engineering','organization','workspace'].includes(scope) ? null : state.projectId };
    try { await post('/api/v1/memory', body); closeModal(); await loadMemory(); toast('Memory saved.'); } catch (error) { toast(error.message); }
  };
  $('#mem-title').focus();
}

function renderMemoryRetrievalHtml(r) {
  const results = Array.isArray(r?.results) ? r.results : [];
  const terms = Array.isArray(r?.terms) ? r.terms : [];
  return `<div class="card" style="box-shadow:none;padding:11px;"><div class="row"><span class="badge blue">lexical only</span><span class="badge neutral">mode ${esc(r?.mode || 'lexical')}</span><span class="badge ${r?.semantic ? 'orange' : 'green'}">semantic ${r?.semantic ? 'on' : 'off'}</span><span class="badge neutral">match ${esc(r?.match || 'all')}</span><span class="muted small">${esc(r?.total ?? results.length)} total · ${esc(r?.returned ?? results.length)} returned</span></div>
    <div class="muted small" style="margin-top:4px;">Lexical only — no semantic/embedding search. Query: ${r?.query ? `<code>${esc(r.query)}</code>` : 'browse approved memory'}; terms: ${terms.length ? terms.map((t) => `<code>${esc(t)}</code>`).join(' ') : 'none'}.</div>
    ${r?.scoring ? `<div class="muted small">Scoring: ${esc(typeof r.scoring === 'string' ? r.scoring : JSON.stringify(r.scoring))}</div>` : ''}
    ${results.length ? results.map((m) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title"><span class="badge neutral">score ${esc(m.score ?? 0)}</span> <span class="badge neutral">${esc(m.scope || '')}</span> ${m.pinned ? '<span title="Pinned">📌</span> ' : ''}<strong>${esc(m.title || '')}</strong></div><div class="criterion-evidence" style="white-space:pre-wrap;">${esc(m.content || '')}</div></div></div>`).join('') : '<div class="muted small" style="margin-top:4px;">No approved memory matched every term.</div>'}
  </div>`;
}
async function runMemorySearch() {
  const out = $('#memory-search-result');
  try {
    if (!state.projectId) throw new Error('Select an explicit project first — lexical retrieval is project-scoped.');
    const q = $('#memory-search-q')?.value ?? '';
    const limit = Number(($('#memory-search-limit')?.value || '20').trim());
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('Limit must be an integer from 1 to 50.');
    const qs = new URLSearchParams({ projectId: state.projectId, limit: String(limit) });
    if (q.trim()) qs.set('q', q.trim());
    const r = await api('/api/v1/memory/retrieve?' + qs.toString());
    if (out) out.innerHTML = renderMemoryRetrievalHtml(r);
  } catch (error) {
    if (out) out.innerHTML = `<div class="card" style="box-shadow:none;padding:11px;"><span class="badge red">Search unavailable</span> <span class="small">${esc(error.message)}</span></div>`;
    toast(error.message);
  }
}
async function runMemoryExport() {
  try {
    const scope = $('#memory-export-scope')?.value === 'project' ? 'project' : 'all';
    const includeDeleted = Boolean($('#memory-export-deleted')?.checked);
    const q = new URLSearchParams();
    if (scope === 'project') { if (!state.projectId) throw new Error('Select an explicit project first.'); q.set('projectId', state.projectId); }
    if (includeDeleted) q.set('includeDeleted', '1');
    const bundle = await api('/api/v1/memory/export' + (q.toString() ? '?' + q.toString() : ''));
    downloadBlobText(JSON.stringify(bundle, null, 2), 'application/json', safeDownloadName('shall-memory-export-' + (scope === 'project' ? state.projectId : 'all'), 'memory-export') + '.json');
    const n = Array.isArray(bundle.entries) ? bundle.entries.length : 0;
    toast(`Memory export prepared: ${n} entr${n === 1 ? 'y' : 'ies'}. Plaintext JSON — the digest is not an authenticity signature.`);
  } catch (error) { toast(error.message); }
}
function renderMemoryImportResultHtml(r) {
  const c = r?.counts || {};
  const skipped = Array.isArray(r?.skipped) ? r.skipped : [];
  const imported = Array.isArray(r?.imported) ? r.imported : [];
  const skippedHtml = skipped.length ? skipped.map((s) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title"><span class="badge orange">${esc(s.reason || 'skipped')}</span> <code>${esc(s.id || '—')}</code></div></div></div>`).join('') : '<div class="muted small">No entries were skipped.</div>';
  const importedHtml = imported.length ? imported.map((m) => `<div class="muted small" style="margin-top:3px;"><span class="badge ${m.status === 'approved' ? 'green' : 'neutral'}">${esc(m.status || 'imported')}</span> ${esc(m.title || m.id || '—')} <span class="muted">· ${esc(m.id || '—')}</span></div>`).join('') : '<div class="muted small">No entries were imported in this pass.</div>';
  return `<div class="card" style="margin-top:10px;"><div class="row"><span class="badge ${r?.dryRun ? 'blue' : 'green'}">${r?.dryRun ? 'dry run — nothing written' : 'import committed'}</span><span class="badge green">imported ${esc(c.imported ?? imported.length)}</span><span class="badge ${(c.skipped ?? skipped.length) ? 'orange' : 'neutral'}">skipped ${esc(c.skipped ?? skipped.length)}</span><span class="badge ${c.expiredOnImport ? 'orange' : 'neutral'}">expired on import ${esc(c.expiredOnImport ?? 0)}</span></div>
    <div class="section-heading muted small" style="margin-top:7px;">Skipped — left unchanged (no overwrite or merge)</div>${skippedHtml}
    <div class="section-heading muted small" style="margin-top:7px;">Imported entries</div>${importedHtml}
    <div class="muted small" style="margin-top:6px;">Import is an explicit owner action. Skipped duplicates and existing ids are not restored. ${r?.dryRun ? 'The dry run rolled back its simulated inserts — no memory entry or version was written.' : 'Entries counted as expired on import were stored in their expired state; proposed and rejected entries are never promoted.'}</div>
  </div>`;
}
function memoryImportSourceMapHtml(bundle) {
  const entries = Array.isArray(bundle?.entries) ? bundle.entries : [];
  const ids = [...new Set(entries.map((e) => e.projectId).filter((id) => typeof id === 'string' && id))];
  if (!ids.length) return '<div class="muted small">No project-scoped entries in this bundle — nothing to map.</div>';
  return ids.map((id, index) => `<div class="form-row"><label for="memory-import-map-${index}">Source project <code>${esc(id)}</code> → destination</label><select class="select" id="memory-import-map-${index}" data-memory-map-source="${esc(id)}"><option value="">Keep same id (must already exist in the destination)</option>${(state.projects || []).map((p) => `<option value="${esc(p.id)}">${esc(p.name)} · ${esc(p.id)}</option>`).join('')}</select></div>`).join('');
}
function openMemoryImportModal() {
  state.memoryImportBundle = null;
  openWideModal(`<h2 id="v3-modal-title">Import memory bundle</h2>
    <p>Choose an exported JSON bundle. Preview runs the same validation and simulated inserts (dry run) and rolls them back. Nothing is written until you explicitly confirm. Import never overwrites or merges existing memory.</p>
    <div class="muted small">The bundle is plaintext JSON and may contain sensitive personal memory. Its SHA-256 digest detects accidental corruption or edits only — it is not an authenticity signature and does not prove who approved an entry. Import trusts coherent owner-supplied approval records.</div>
    <div class="form-row"><label for="memory-import-file">Bundle file (.json)</label><input class="input" id="memory-import-file" type="file" accept="application/json,.json" /></div>
    <div id="memory-import-preview" class="card" style="box-shadow:none;">No bundle loaded yet. Choose a JSON export to inspect its source project ids and map destinations before previewing.</div>
    <div id="memory-import-result" role="region" aria-live="polite"></div>
    <div class="form-actions"><button class="btn" id="memory-import-close">Close</button><button class="btn" id="memory-import-dry-run" disabled>Preview import (dry run)</button><button class="btn primary" id="memory-import-confirm" disabled>Confirm import</button></div>`);
  $('#memory-import-close').onclick = closeModal;
  $('#memory-import-dry-run').onclick = () => runMemoryImport(true);
  $('#memory-import-confirm').onclick = () => runMemoryImport(false);
  $('#memory-import-file').onchange = async () => {
    state.memoryImportBundle = null;
    const preview = $('#memory-import-preview'); const resultEl = $('#memory-import-result');
    const dryBtn = $('#memory-import-dry-run'); const confirmBtn = $('#memory-import-confirm');
    if (resultEl) resultEl.innerHTML = '';
    if (dryBtn) dryBtn.disabled = true; if (confirmBtn) confirmBtn.disabled = true;
    const file = $('#memory-import-file')?.files?.[0]; if (!file) return;
    try {
      const text = await file.text(); let bundle;
      try { bundle = JSON.parse(text); } catch { throw new Error('Bundle must be valid JSON.'); }
      if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) throw new Error('Bundle must be a JSON object.');
      state.memoryImportBundle = bundle;
      const entries = Array.isArray(bundle.entries) ? bundle.entries : [];
      if (preview) preview.innerHTML = `<div class="row"><span class="badge neutral">format ${esc(bundle.format || 'unknown')}</span><span class="badge neutral">version ${esc(bundle.version ?? '—')}</span><span class="badge neutral">entries ${esc(entries.length)}</span><span class="muted small">${esc(file.name || 'bundle.json')} · exported ${esc(bundle.exportedAt ? fmtTime(bundle.exportedAt) : '—')}</span></div><div class="section-heading muted small" style="margin-top:7px;">Project mapping (optional)</div>${memoryImportSourceMapHtml(bundle)}<div class="muted small">Choose a destination for each source project id that does not already exist here. Distinct source projects must not map to the same destination.</div>`;
      preview?.querySelectorAll('[data-memory-map-source]').forEach((sel) => { sel.onchange = () => { if (confirmBtn) confirmBtn.disabled = true; if (resultEl) resultEl.innerHTML = ''; }; });
      if (dryBtn) dryBtn.disabled = false;
    } catch (error) {
      if (preview) preview.innerHTML = `<div class="row"><span class="badge red">Bundle not loaded</span> <span class="small">${esc(error.message)}</span></div>`;
    }
  };
}
async function runMemoryImport(dryRun) {
  const resultEl = $('#memory-import-result');
  try {
    if (!state.memoryImportBundle) throw new Error('Choose a JSON memory bundle first.');
    const projectIdMap = {};
    document.querySelectorAll('[data-memory-map-source]').forEach((sel) => { const dest = (sel.value || '').trim(); if (dest) projectIdMap[sel.dataset.memoryMapSource] = dest; });
    const r = await post('/api/v1/memory/import', { bundle: state.memoryImportBundle, projectIdMap, dryRun: Boolean(dryRun) });
    if (resultEl) resultEl.innerHTML = renderMemoryImportResultHtml(r);
    const confirmBtn = $('#memory-import-confirm');
    if (confirmBtn) confirmBtn.disabled = !dryRun;
    toast(dryRun ? 'Memory import preview (dry run) — nothing written.' : 'Memory import committed; nothing was overwritten.');
    if (!dryRun) await loadMemory();
  } catch (error) {
    if (resultEl) resultEl.innerHTML = `<div class="card" style="margin-top:10px;"><span class="badge red">Import blocked</span> <span class="small">${esc(error.message)}</span></div>`;
    toast(error.message);
  }
}

const SPEC_STATUSES = ['DRAFT','REVIEW','REFINE','APPROVE','PLAN','EXECUTE','VERIFY'];
const SPEC_CLASSES = ['owner_requested','derived_technical_dependency','suggested_improvement','assumption','unresolved_decision','out_of_scope'];
async function loadSpecs() {
  const data = await api('/api/v1/specs' + projectQuery());
  const items = await Promise.all((data.specs || []).map(async (sp) => { try { return await api('/api/v1/specs/' + encodeURIComponent(sp.id)); } catch { return sp; } }));
  state.specs = items;
  const cards = items.length ? items.map((sp) => `<div class="card" style="margin-bottom:10px;">
      <div class="row"><span class="status st-${sp.status === 'VERIFY' ? 'done' : sp.approvedBy ? 'in_progress' : 'pending'}">${esc(sp.status)}</span><strong style="flex:1;">${esc(sp.title)}</strong><span class="muted small">v${sp.version} · ${esc(fmtTime(sp.updatedAt))}</span>${sp.missionId ? '<span class="badge green">mission linked</span>' : ''}</div>
      <p style="margin:7px 0 5px;color:var(--muted);font-size:12.5px;">${esc(sp.idea)}</p>
      ${Object.entries(sp.sections || {}).filter(([, v]) => v && (!Array.isArray(v) || v.length)).map(([k, v]) => `<div class="muted small"><strong>${esc(k)}:</strong> ${esc(Array.isArray(v) ? v.join(' · ') : String(v))}</div>`).join('')}
      <div class="row" style="margin-top:7px;">${SPEC_CLASSES.map((c) => `<span class="badge ${c === 'owner_requested' ? 'green' : c === 'unresolved_decision' ? 'orange' : c === 'out_of_scope' ? 'neutral' : 'blue'}">${esc(c)} ${sp.classificationCounts?.[c] ?? 0}</span>`).join('')}</div>
      ${(sp.requirements || []).length ? `<details style="margin-top:7px;"><summary class="small muted">Requirements (${sp.requirements.length})</summary>${sp.requirements.map((r) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title">${esc(r.key)} · ${esc(r.wording)}</div><div class="criterion-evidence">${esc(r.classification)}${r.section ? ' · ' + esc(r.section) : ''}</div></div></div>`).join('')}</details>` : '<div class="muted small">No requirements recorded.</div>'}
      <details style="margin-top:6px;"><summary class="small muted">Version history (${sp.versions?.length ?? 0})</summary>${(sp.versions || []).map((v) => `<div class="muted small" style="margin-top:4px;"><strong>v${v.version} · ${esc(v.status)}</strong> · ${esc(v.changedBy)}${v.changeReason ? ' — ' + esc(v.changeReason) : ''} · ${esc(fmtTime(v.createdAt))}</div>`).join('')}</details>
      <div class="row" style="margin-top:9px;"><select class="plain-select" data-spec-to="${esc(sp.id)}" aria-label="Transition specification ${esc(sp.title)}">${SPEC_STATUSES.map((st) => `<option value="${st}" ${st === sp.status ? 'selected' : ''}>${st}</option>`).join('')}</select><button class="btn small" data-spec-transition="${esc(sp.id)}">Apply transition</button>${sp.missionId ? '' : `<button class="btn small primary" data-spec-mission="${esc(sp.id)}">Create mission</button>`}<a class="btn small" href="/api/v1/specs/${esc(sp.id)}/export?format=md" download>Export Markdown</a><a class="btn small" href="/api/v1/specs/${esc(sp.id)}/export?format=html" target="_blank" rel="noopener">Print / PDF</a></div>
    </div>`).join('') : '<div class="empty"><h3>No specifications yet</h3><p>Describe an idea, classify every requirement explicitly and guide it through DRAFT → REVIEW → REFINE → APPROVE → PLAN → EXECUTE → VERIFY. Only approved owner_requested scope is promoted into a mission.</p></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Smart Spec Builder</h2><p>Structured product specifications. Suggestions, assumptions, unresolved decisions and out-of-scope items stay clearly separate from owner-requested scope.</p></div><button class="btn primary" data-spec-new>＋ New specification</button></div>${cards}</div>`;
}
function openSpecModal() {
  openModal(`<h2 id="v3-modal-title">New specification</h2><p>Write the idea and explicitly classify requirements. Only owner_requested items can enter the mission scope.</p>
    <div class="form-row"><label for="spec-title">Title</label><input class="input" id="spec-title" placeholder="Provider subscriptions" maxlength="240" /></div>
    <div class="form-row"><label for="spec-idea">Idea / brief</label><textarea class="input" id="spec-idea" rows="2" placeholder="I want monthly and yearly subscriptions for healthcare providers."></textarea></div>
    <div class="form-row"><label for="spec-objective">Objective</label><input class="input" id="spec-objective" placeholder="Subscription billing" /></div>
    <div class="form-row"><label for="spec-justification">Business justification</label><input class="input" id="spec-justification" placeholder="Recurring revenue" /></div>
    <div class="form-row"><label for="spec-functional">Functional requirements (section text)</label><textarea class="input" id="spec-functional" rows="2"></textarea></div>
    <div class="form-row"><label for="spec-acceptance">Acceptance criteria (one per line)</label><textarea class="input" id="spec-acceptance" rows="2"></textarea></div>
    <div class="form-row"><label for="spec-owner">Owner-requested requirements (one per line)</label><textarea class="input" id="spec-owner" rows="2" placeholder="Monthly and yearly subscriptions"></textarea></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="spec-suggested">Suggested improvements (one per line)</label><textarea class="input" id="spec-suggested" rows="2"></textarea></div><div class="form-row" style="flex:1;"><label for="spec-assumptions">Assumptions (one per line)</label><textarea class="input" id="spec-assumptions" rows="2"></textarea></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="spec-unresolved">Unresolved decisions (one per line)</label><textarea class="input" id="spec-unresolved" rows="2"></textarea></div><div class="form-row" style="flex:1;"><label for="spec-out">Out of scope (one per line)</label><textarea class="input" id="spec-out" rows="2"></textarea></div></div>
    <div class="muted small">Derived technical dependencies can be added through the API with explicit classification; UI capture covers owner_requested, suggested_improvement, assumption, unresolved_decision and out_of_scope.</div>
    <div class="form-actions"><button class="btn" id="spec-cancel">Cancel</button><button class="btn primary" id="spec-save">Create draft</button></div>`);
  $('#spec-cancel').onclick = closeModal;
  $('#spec-save').onclick = async () => {
    if (!state.projectId) { toast('Select an explicit project first.'); return; }
    const lines = (id) => document.getElementById(id).value.split('\n').map((x) => x.trim()).filter(Boolean);
    let n = 0; const requirements = [];
    for (const [id, classification] of [['spec-owner','owner_requested'],['spec-suggested','suggested_improvement'],['spec-assumptions','assumption'],['spec-unresolved','unresolved_decision'],['spec-out','out_of_scope']]) for (const wording of lines(id)) requirements.push({ key: `R${++n}`, wording, classification });
    const sections = { objective: $('#spec-objective').value.trim(), businessJustification: $('#spec-justification').value.trim(), functionalRequirements: $('#spec-functional').value.trim(), acceptanceCriteria: lines('spec-acceptance') };
    try {
      await post('/api/v1/specs', { projectId: state.projectId, title: $('#spec-title').value.trim(), idea: $('#spec-idea').value.trim(), sections, requirements });
      closeModal(); await loadSpecs(); toast('Specification created in DRAFT.');
    } catch (error) { toast(error.message); }
  };
  $('#spec-title').focus();
}

function graphPreviewBadge(preview) {
  if (!preview) return '<span class="badge neutral">preview unavailable</span>';
  return preview.upToDate ? '<span class="badge green">up to date</span>' : '<span class="badge orange">out of date</span>';
}
function graphChangesHtml(changes) {
  const nodes = changes?.nodes || {}; const edges = changes?.edges || {};
  return `<div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(210px,1fr));">
    <div class="card"><strong>Nodes</strong><div class="muted small" style="margin-top:4px;">created ${esc(nodes.created ?? 0)} · updated ${esc(nodes.updated ?? 0)} · unchanged ${esc(nodes.unchanged ?? 0)} · revived ${esc(nodes.revived ?? 0)}</div></div>
    <div class="card"><strong>Edges</strong><div class="muted small" style="margin-top:4px;">created ${esc(edges.created ?? 0)} · updated ${esc(edges.updated ?? 0)} · unchanged ${esc(edges.unchanged ?? 0)} · revived ${esc(edges.revived ?? 0)}</div></div>
  </div>`;
}
function openGraphPreviewModal(p) {
  const changedSources = Array.isArray(p.changedSources) ? p.changedSources : [];
  const sourceRows = Object.entries(p.sources || {}).filter(([, v]) => v && ((v.created || 0) + (v.updated || 0) + (v.stale || 0) > 0)).map(([name, v]) => `<tr><td><code>${esc(name)}</code></td><td>${esc(v.scanned ?? 0)}</td><td>${esc(v.created ?? 0)}</td><td>${esc(v.updated ?? 0)}</td><td>${esc(v.unchanged ?? 0)}</td><td>${esc(v.stale ?? 0)}</td></tr>`).join('');
  openWideModal(`<h2 id="v3-modal-title">Context Graph index preview — ${esc(p.mode || 'incremental')}</h2>
    <p>Read-only dry run. Nothing was written, marked stale, updated or deleted.</p>
    <div class="row">${graphPreviewBadge(p)}<span class="muted small">${esc(p.nodesSeen ?? 0)} nodes seen · ${esc(p.edgesSeen ?? 0)} edges seen · ${esc(p.staleNodes ?? 0)} stale nodes · ${esc(p.staleEdges ?? 0)} stale edges</span></div>
    ${graphChangesHtml(p.changes)}
    <div class="card" style="margin-top:8px;"><strong>Changed sources</strong><div class="row" style="margin-top:5px;">${changedSources.length ? changedSources.map((s) => `<span class="badge neutral"><code>${esc(s)}</code></span>`).join('') : '<span class="muted small">None.</span>'}</div></div>
    ${sourceRows ? `<div class="card" style="margin-top:8px;overflow-x:auto;"><table class="cmp"><thead><tr><th>Source</th><th>Scanned</th><th>Created</th><th>Updated</th><th>Unchanged</th><th>Stale</th></tr></thead><tbody>${sourceRows}</tbody></table></div>` : ''}
    <div class="muted small" style="margin-top:9px;">Incremental mode writes only new or changed records. Full mode refreshes every observed record. This preview does not search semantically, embed text or modify inferred links.</div>
    <div class="form-actions"><button class="btn primary" id="graph-preview-close">Close</button></div>`);
  $('#graph-preview-close').onclick = closeModal;
}
async function previewGraphIndex({ showModal = true } = {}) {
  if (!state.projectId) return null;
  const mode = $('#graph-index-mode')?.value === 'full' ? 'full' : 'incremental';
  try {
    const p = await api(`/api/v1/context-graph/preview?projectId=${encodeURIComponent(state.projectId)}&mode=${encodeURIComponent(mode)}`);
    state.graphPreview = p;
    if (showModal) openGraphPreviewModal(p);
    return p;
  } catch (error) { toast(error.message); return null; }
}
async function loadGraph() {
  if (!state.projectId) { $('#v3-view').innerHTML = '<div class="view-inner"><div class="empty"><h3>Select a project</h3><p>The Context Graph is project-scoped; no cross-project links are indexed or traversed.</p></div></div>'; return; }
  const q = '?projectId=' + encodeURIComponent(state.projectId);
  const [summary, nodesData, edgesData, preview] = await Promise.all([
    api('/api/v1/context-graph/summary' + q),
    api('/api/v1/context-graph/nodes' + q),
    api('/api/v1/context-graph/edges' + q),
    api(`/api/v1/context-graph/preview?projectId=${encodeURIComponent(state.projectId)}&mode=incremental`).catch(() => null),
  ]);
  state.graphPreview = preview;
  const nodes = nodesData.nodes || []; const edges = edgesData.edges || [];
  state.graphNodes = nodes;
  const nodeCards = nodes.length ? nodes.map((n) => `<div class="card" style="margin-bottom:7px;">
      <div class="row"><span class="badge neutral">${esc(n.nodeType)}</span><strong style="flex:1;">${esc(n.label)}</strong>${n.stale ? '<span class="badge red">stale</span>' : '<span class="badge green">observed</span>'}</div>
      ${n.summary ? `<div class="muted small" style="margin-top:4px;">${esc(n.summary)}</div>` : ''}
      <div class="muted small" style="margin-top:3px;"><code>${esc(n.sourceRef || n.sourceId)}</code>${Object.keys(n.metadata || {}).length ? ' · ' + esc(JSON.stringify(n.metadata)) : ''}</div>
      <div class="row" style="margin-top:6px;"><button class="btn small ghost" data-graph-impact="${esc(n.id)}">What is affected?…</button></div>
    </div>`).join('') : '<div class="empty"><h3>Graph is empty</h3><p>Index this project to connect prompts, requirements, acceptance criteria, verification runs/findings, missions, specs and capabilities. Observed relationships come from canonical records; inferred links require evidence.</p></div>';
  const edgeRows = edges.length ? edges.map((e) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title">${esc(e.fromLabel || e.fromNodeId)} <span class="muted">—${esc(e.relation)}→</span> ${esc(e.toLabel || e.toNodeId)}</div><div class="criterion-evidence">${esc(e.provenance)} · confidence ${esc(e.confidence)}${e.evidence ? ' · ' + esc(e.evidence) : ''}${e.stale ? ' · stale' : ''}</div></div></div>`).join('') : '<div class="muted small">No edges yet.</div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Context Graph</h2><p>Project-scoped records and relationships. Observed links come from canonical data; inferred links are explicit evidence-bearing hypotheses.</p></div><div class="row"><label class="muted small" for="graph-index-mode">Index mode</label><select id="graph-index-mode" class="plain-select"><option value="incremental">incremental</option><option value="full">full</option></select><button class="btn" data-graph-preview>Preview next index</button><button class="btn primary" data-graph-index>Index project</button></div></div>
    <div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr));"><div class="card"><div class="muted small">Nodes</div><strong style="font-size:20px;">${summary.nodeCount}</strong></div><div class="card"><div class="muted small">Edges</div><strong style="font-size:20px;">${summary.edgeCount}</strong></div><div class="card"><div class="muted small">Stale nodes</div><strong style="font-size:20px;">${summary.staleNodes}</strong></div><div class="card"><div class="muted small">Stale edges</div><strong style="font-size:20px;">${summary.staleEdges}</strong></div></div>
    <div class="row" style="margin:6px 0 10px;"><span class="muted small">${summary.lastIndexedAt ? 'Last content write ' + esc(fmtTime(summary.lastIndexedAt)) : 'Not indexed yet.'} · Node types: ${esc(Object.entries(summary.byType || {}).map(([k, v]) => `${k} ${v}`).join(', ') || 'none')}</span>${graphPreviewBadge(preview)}${preview ? `<span class="muted small">incremental preview: ${esc(preview.nodesSeen ?? 0)} nodes and ${esc(preview.edgesSeen ?? 0)} edges seen${preview.upToDate ? '; no writes planned.' : `; pending changes in ${esc((preview.changedSources || []).length)} source(s).`}</span>` : ''}</div>
    <div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));"><div><div class="section-heading muted small">Nodes</div>${nodeCards}</div><div><div class="section-heading muted small">Relationships (${edges.length})</div><div class="card">${edgeRows}</div></div></div></div>`;
}

const CHALLENGE_TYPES = ['assumption','supporting_evidence','contradictory_evidence','missing_information','alternative_explanation','failure_scenario','cost_implication','operational_risk','benefit','reversibility','safer_alternative','validation_experiment','condition_change','recommendation'];
const CHALLENGE_FACTS = ['fact','estimate','opinion','unknown'];
async function loadChallenges() {
  const data = await api('/api/v1/challenger/reviews' + projectQuery());
  const items = data.reviews || [];
  const cards = items.length ? items.map((r) => `<div class="card" style="margin-bottom:10px;">
      <div class="row"><span class="status st-${r.status === 'decided' ? 'done' : r.status === 'review' ? 'in_progress' : 'pending'}">${esc(r.status)}</span><strong style="flex:1;">${esc(r.title)}</strong>${r.outcome ? `<span class="badge ${r.outcome === 'adopt' ? 'green' : r.outcome === 'reject' ? 'red' : 'orange'}">${esc(r.outcome)}</span>` : ''}</div>
      <p style="margin:7px 0 5px;font-size:13px;"><strong>Decision under review:</strong> ${esc(r.decision)}</p>
      ${r.context ? `<div class="muted small">${esc(r.context)}</div>` : ''}
      <div class="muted small" style="margin-top:5px;">Reviewer: ${esc(r.reviewer || 'not submitted')} · independence: ${r.independent ? 'confirmed' : 'not yet confirmed'}${r.independenceStatement ? ' — ' + esc(r.independenceStatement) : ''}${r.decisionConditions ? ' · conditions: ' + esc(r.decisionConditions) : ''}</div>
      <div class="row" style="margin-top:7px;">${CHALLENGE_TYPES.filter((t) => r.typeCounts?.[t]).map((t) => `<span class="badge neutral">${esc(t)} ${r.typeCounts[t]}</span>`).join('') || '<span class="muted small">No challenge points yet.</span>'}</div>
      ${(r.points || []).length ? `<details style="margin-top:7px;"><summary class="small muted">Structured challenge points (${r.points.length})</summary>${r.points.map((p) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title">${esc(p.type)} · ${esc(p.statement)}</div><div class="criterion-evidence">${esc(p.factClass)} · confidence ${esc(p.confidence)}${p.evidence ? ' · ' + esc(p.evidence) : ''}</div></div></div>`).join('')}</details>` : ''}
      <div class="row" style="margin-top:9px;">${r.status === 'draft' || r.status === 'review' ? `<button class="btn small primary" data-challenge-point="${esc(r.id)}">＋ Add point</button>` : ''}${r.status === 'draft' ? `<button class="btn small" data-challenge-submit="${esc(r.id)}">Submit for independent review</button>` : ''}${r.status === 'review' ? `<button class="btn small primary" data-challenge-decide="${esc(r.id)}">Owner decision…</button>` : ''}</div>
    </div>`).join('') : '<div class="empty"><h3>No decision challenges yet</h3><p>Submit a decision, strategy or completion claim for independent critical review. Record assumptions, contradictory evidence, missing information, failure scenarios and validation experiments with explicit fact classes.</p></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Challenger</h2><p>Independent critical review. Facts, estimates, opinions and unknowns are explicitly classified; the author cannot self-certify independence or decide without a submitted review.</p></div><button class="btn primary" data-challenge-new>＋ New challenge</button></div>${cards}</div>`;
}
function openChallengeModal() {
  openModal(`<h2 id="v3-modal-title">New decision challenge</h2><p>Describe the decision and context; add structured points next. A different reviewer must submit the review before the owner decides.</p>
    <div class="form-row"><label for="challenge-title">Title</label><input class="input" id="challenge-title" placeholder="Challenge launch readiness" maxlength="240" /></div>
    <div class="form-row"><label for="challenge-decision">Decision under review</label><textarea class="input" id="challenge-decision" rows="3" placeholder="Launch in Egypt next month with current pricing."></textarea></div>
    <div class="form-row"><label for="challenge-context">Context (optional)</label><textarea class="input" id="challenge-context" rows="2"></textarea></div>
    <div class="form-actions"><button class="btn" id="challenge-cancel">Cancel</button><button class="btn primary" id="challenge-save">Create draft</button></div>`);
  $('#challenge-cancel').onclick = closeModal;
  $('#challenge-save').onclick = async () => {
    if (!state.projectId) { toast('Select an explicit project first.'); return; }
    try { await post('/api/v1/challenger/reviews', { projectId: state.projectId, title: $('#challenge-title').value.trim(), decision: $('#challenge-decision').value.trim(), context: $('#challenge-context').value.trim() || null }); closeModal(); await loadChallenges(); toast('Challenge created in draft.'); } catch (error) { toast(error.message); }
  };
  $('#challenge-title').focus();
}
function openChallengePointModal(reviewId) {
  openModal(`<h2 id="v3-modal-title">Add challenge point</h2><p>Classify the statement as fact, estimate, opinion or unknown and point to evidence where available.</p>
    <div class="row"><div class="form-row" style="flex:1;"><label for="point-type">Type</label><select class="select" id="point-type">${CHALLENGE_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('')}</select></div><div class="form-row" style="flex:1;"><label for="point-fact">Fact class</label><select class="select" id="point-fact">${CHALLENGE_FACTS.map((f) => `<option value="${f}" ${f === 'unknown' ? 'selected' : ''}>${f}</option>`).join('')}</select></div></div>
    <div class="form-row"><label for="point-statement">Statement</label><textarea class="input" id="point-statement" rows="2" placeholder="At least 100 clinics will pay monthly."></textarea></div>
    <div class="form-row"><label for="point-evidence">Evidence (optional)</label><input class="input" id="point-evidence" placeholder="Pilot notes, test output, source URL…" /></div>
    <div class="form-row"><label for="point-confidence">Confidence (0–1)</label><input class="input" id="point-confidence" type="number" min="0" max="1" step="0.05" value="0.5" /></div>
    <div class="form-actions"><button class="btn" id="point-cancel">Cancel</button><button class="btn primary" id="point-save">Add point</button></div>`);
  $('#point-cancel').onclick = closeModal;
  $('#point-save').onclick = async () => {
    try { await post(`/api/v1/challenger/reviews/${encodeURIComponent(reviewId)}/points`, { type: $('#point-type').value, factClass: $('#point-fact').value, statement: $('#point-statement').value.trim(), evidence: $('#point-evidence').value.trim() || null, confidence: Number($('#point-confidence').value) }); closeModal(); await loadChallenges(); toast('Challenge point recorded.'); } catch (error) { toast(error.message); }
  };
  $('#point-statement').focus();
}

async function loadTemplates() {
  const data = await api('/api/v1/templates');
  state.templates = data.templates || [];
  const cards = state.templates.length ? state.templates.map((t) => `<div class="card" style="margin-bottom:9px;">
      <div class="row"><span class="badge neutral">${esc(t.category)}</span><strong style="flex:1;">${esc(t.name)}</strong><span class="muted small">v${t.version} · ${t.builtin ? 'built-in' : 'custom'}</span></div>
      <p style="margin:7px 0 5px;color:var(--muted);font-size:12.5px;">${esc(t.description || '')}</p>
      <div class="muted small"><strong>Brief:</strong> ${esc(String(t.config.productBrief || '').slice(0, 240))}</div>
      <div class="row" style="margin-top:6px;"><span class="badge neutral">${t.config.requirements?.length ?? 0} requirements</span><span class="badge neutral">${t.config.initialBacklog?.length ?? 0} backlog seeds</span><span class="badge neutral">${t.config.workforce?.length ?? 0} suggested roles</span></div>
      <div class="row" style="margin-top:9px;"><button class="btn small" data-template-preview="${esc(t.id)}">Preview</button><button class="btn small" data-template-scaffold="${esc(t.id)}">Starter files</button><button class="btn small primary" data-template-use="${esc(t.id)}">Use template…</button></div>
    </div>`).join('') : '<div class="empty"><h3>No templates</h3><p>No templates are registered.</p></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Startup Templates</h2><p>Generic company/product foundations with preview, versions, export/import and isolated project creation. Template requirements are suggestions; review the generated draft specification.</p></div></div>${cards}</div>`;
}
async function templatePreview(id) {
  try {
    const p = await api(`/api/v1/templates/${encodeURIComponent(id)}/preview`);
    openModal(`<h2 id="v3-modal-title">Template preview — ${esc(p.template.name)}</h2><p>Preview has no side effects. Instantiating creates one project and one draft specification only; no repository, paid service or external resource is created.</p><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:10px;max-height:55vh;overflow:auto;">${esc(JSON.stringify({ category: p.template.category, version: p.template.version, sideEffects: p.sideEffects, note: p.note, wouldCreate: p.wouldCreate, roadmap: p.template.config.roadmap, initialBacklog: p.template.config.initialBacklog, requirements: p.template.config.requirements }, null, 2))}</pre><div class="form-actions"><button class="btn primary" id="template-preview-close">Close</button></div>`);
    $('#template-preview-close').onclick = closeModal;
  } catch (error) { toast(error.message); }
}
async function templateScaffold(id) {
  const projectName = prompt('Optional project name for this starter-file preview (leave blank for the template default):', '');
  if (projectName === null) return;
  const qs = projectName.trim() ? '?projectName=' + encodeURIComponent(projectName.trim()) : '';
  try {
    const p = await api(`/api/v1/templates/${encodeURIComponent(id)}/scaffold${qs}`);
    const files = Array.isArray(p.files) ? p.files : [];
    const fileCount = p.validation?.fileCount ?? files.length;
    const totalBytes = p.validation?.totalBytes ?? files.reduce((sum, f) => sum + (Number(f.bytes) || 0), 0);
    const fileCards = files.length ? files.map((file) => `<details class="card" style="margin-bottom:6px;padding:9px 11px;"><summary class="small" style="cursor:pointer;"><code>${esc(file.path)}</code> <span class="muted">· ${esc(file.bytes)} bytes</span></summary><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:42vh;overflow:auto;">${esc(file.content)}</pre></details>`).join('') : '<div class="muted small">No starter files were returned.</div>';
    openWideModal(`<h2 id="v3-modal-title">Starter files — ${esc(p.template?.name || 'Template')}</h2>
      <p><strong>Preview only — no repository or files were written.</strong> This is a deterministic data-only scaffold; no git init, install, CI or deploy is performed.</p>
      <div class="row"><span class="badge neutral">v${esc(p.template?.version ?? '—')}</span><span class="badge neutral">${esc(p.template?.category || 'uncategorized')}</span><strong>${esc(p.projectName || '—')}</strong><code>${esc(p.packageName || '—')}</code></div>
      <div class="row" style="margin-top:6px;"><span class="badge neutral">${esc(fileCount)} files</span><span class="badge neutral">${esc(totalBytes)} bytes</span><span class="badge green">writes: ${esc(p.writes || 'none')}</span><span class="badge green">side effects: ${esc(p.sideEffects || 'none')}</span></div>
      <div class="muted small" style="margin-top:5px;">Format ${esc(p.format || '—')} · deterministic ${p.deterministic === false ? 'no' : 'yes'} · digest <code>${esc(p.contentDigest || '—')}</code></div>
      <div class="muted small" style="margin:5px 0 9px;">${esc(p.note || 'Generated files are data only; review before writing or enabling CI.')}</div>
      <div style="max-height:44vh;overflow:auto;">${fileCards}</div>
      <div class="form-actions"><button class="btn" id="template-scaffold-close">Close</button><button class="btn primary" id="template-scaffold-download">Download scaffold JSON</button></div>`);
    $('#template-scaffold-close').onclick = closeModal;
    $('#template-scaffold-download').onclick = async () => {
      try {
        const payload = await api(`/api/v1/templates/${encodeURIComponent(id)}/scaffold/export${qs}`);
        downloadBlobText(JSON.stringify(payload, null, 2), 'application/json', safeDownloadName(payload.packageName, 'template') + '.scaffold.json');
        toast('Scaffold JSON download prepared.');
      } catch (error) { toast(error.message); }
    };
  } catch (error) { toast(error.message); }
}
async function useTemplate(id) {
  const name = prompt('Name for the new project:', 'New Template Project'); if (!name || !name.trim()) return;
  if (!state.workspaceId) { toast('Choose an explicit workspace before creating a project.'); return; }
  try {
    const r = await post(`/api/v1/templates/${encodeURIComponent(id)}/instantiate`, { name: name.trim(), kind: 'greenfield', workspaceId: state.workspaceId });
    await loadProjects(); await selectProject(r.project.id); renderProjectLists(); renderHeader(); await loadTemplates();
    toast(`Project "${r.project.name}" created with draft specification ${r.specification.id}. Template suggestions remain suggestions.`);
  } catch (error) { toast(error.message); }
}

const MODEL_CATEGORIES = ['code_generation','architecture_analysis','testing','debugging','documentation','general'];
const MODEL_REQ_METRICS = [['functional_quality','Functional quality'],['tool_reliability','Tool reliability'],['task_quality','Task quality'],['latency_ms','Latency (ms)'],['memory_gb','Memory (GB)']];
async function loadModelEvolution() {
  const filterCategory = state.modelEvolutionCategory || '';
  const [rData, cData] = await Promise.all([api('/api/v1/model-evolution/reviews' + (filterCategory ? '?taskCategory=' + encodeURIComponent(filterCategory) : '')), api('/api/v1/model-evolution/champions')]);
  const reviews = rData.reviews || []; const champions = cData.champions || []; state.modelReviews = reviews;
  const board = champions.length ? champions.map((c) => `<div class="card" style="margin-bottom:7px;"><div class="row"><span class="badge neutral">${esc(c.task_category)}</span><strong style="flex:1;">${esc(c.model_identifier)}${c.model_version ? ' · ' + esc(c.model_version) : ''}</strong></div><div class="muted small">Previous: ${esc(c.previous_model_identifier || 'none')} · review ${esc(c.review_id || '—')} · promoted ${esc(fmtTime(c.promoted_at))}</div>${c.previous_model_identifier ? `<div class="row" style="margin-top:6px;"><button class="btn small ghost" data-model-rollback="${esc(c.task_category)}">Rollback…</button></div>` : ''}</div>`).join('') : '<div class="empty"><p>No champion has been promoted yet. Evaluate a challenger against the incumbent and promote by task category when the measured evidence supports it.</p></div>';
  const cards = reviews.length ? reviews.map((r) => `<div class="card" style="margin-bottom:10px;">
      <div class="row"><span class="status st-${r.status === 'promoted' ? 'done' : r.status === 'evaluated' ? 'in_progress' : 'pending'}">${esc(r.status)}</span><span class="badge ${r.recommendation === 'promote' ? 'green' : r.recommendation === 'not_qualified' ? 'red' : r.recommendation === 'keep_champion' ? 'orange' : 'neutral'}">${esc(r.recommendation)}</span><strong style="flex:1;">${esc(r.taskCategory)}</strong></div>
      <p style="margin:7px 0 5px;font-size:13px;"><strong>Champion:</strong> ${esc(r.championIdentifier)}${r.championVersion ? ' (' + esc(r.championVersion) + ')' : ''} → <strong>Challenger:</strong> ${esc(r.candidateIdentifier)}${r.candidateVersion ? ' (' + esc(r.candidateVersion) + ')' : ''}</p>
      <div class="muted small">Source/identity ${r.sourceVerified ? '✓' : '✗'} · compatibility ${esc(r.compatibility)} · license ${r.licenseSuitable ? '✓' : '✗'} ${esc(r.licenseName || '')} · storage ${r.storageVerified ? '✓' : '✗'} · context ${esc(r.contextWindow || '—')} · tools ${esc(r.toolSupport || '—')}</div>
      <div class="row" style="margin-top:6px;">${r.measurements.map((m) => `<span class="badge ${m.candidateBetter ? 'green' : m.tie ? 'neutral' : 'red'}">${esc(m.metric)} ${esc(m.championValue)} → ${esc(m.candidateValue)}</span>`).join('') || '<span class="muted small">No measurements yet.</span>'}</div>
      ${r.summary ? `<div class="muted small" style="margin-top:6px;">${esc(r.summary)}</div>` : ''}
      <div class="row" style="margin-top:8px;">${r.status === 'draft' || r.status === 'evaluated' ? `<button class="btn small" data-model-measure="${esc(r.id)}">Add measurements…</button>` : ''}${r.status === 'draft' || r.status === 'evaluated' ? `<button class="btn small primary" data-model-evaluate="${esc(r.id)}">Evaluate</button>` : ''}${r.status === 'evaluated' && r.recommendation === 'promote' ? `<button class="btn small primary" data-model-promote="${esc(r.id)}">Promote challenger</button>` : ''}</div>
    </div>`).join('') : '<div class="empty"><h3>No Champion vs Challenger reviews yet</h3><p>Record candidate identity, compatibility, license and storage gates, add measured results (not just a newer version), evaluate and promote only by task category with rollback history.</p></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Model Evolution</h2><p>Champion vs Challenger. Recommendations require measured evidence and qualified gates; promotion is manual by task category. Promoted champions are consumed by the router only when live-eligible for the matching category — promotion does not download/remove models or guarantee routing.</p></div><div class="row"><label class="muted small" for="mev-filter-category">Filter task category</label><select class="plain-select" id="mev-filter-category"><option value="">All categories</option>${MODEL_CATEGORIES.map((c) => `<option value="${c}" ${state.modelEvolutionCategory === c ? 'selected' : ''}>${c}</option>`).join('')}</select><button class="btn primary" data-model-new>＋ New comparison</button></div></div>
    <div class="section-heading muted small">Champions</div>${board}<div class="section-heading muted small" style="margin-top:12px;">Challenger reviews${filterCategory ? ` · ${esc(filterCategory)}` : ''}</div>${cards}</div>`;
  const mevFilter = $('#mev-filter-category'); if (mevFilter) mevFilter.onchange = async () => { state.modelEvolutionCategory = mevFilter.value; await loadModelEvolution(); };
}
function openModelReviewModal() {
  openModal(`<h2 id="v3-modal-title">New Champion vs Challenger review</h2><p>Verify identity/source, compatibility, license, storage and measured evidence before any promotion. This does not download or remove models.</p>
    <div class="form-row"><label for="mev-category">Task category</label><select class="select" id="mev-category">${MODEL_CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join('')}</select></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mev-champ">Champion identifier</label><input class="input" id="mev-champ" placeholder="qwen3-coder:30b" /></div><div class="form-row" style="flex:1;"><label for="mev-champ-v">Champion version</label><input class="input" id="mev-champ-v" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mev-cand">Challenger identifier</label><input class="input" id="mev-cand" placeholder="qwen3-coder:next" /></div><div class="form-row" style="flex:1;"><label for="mev-cand-v">Challenger version</label><input class="input" id="mev-cand-v" /></div></div>
    <div class="form-row"><label for="mev-source">Candidate source (inventory/runtime/source URL)</label><input class="input" id="mev-source" placeholder="ollama installed inventory" /></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mev-license">License</label><input class="input" id="mev-license" placeholder="Apache-2.0" /></div><div class="form-row" style="flex:1;"><label for="mev-compat">Hardware/runtime compatibility</label><select class="select" id="mev-compat"><option value="unknown">unknown</option><option value="compatible">compatible</option><option value="incompatible">incompatible</option></select></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mev-context">Context window</label><input class="input" id="mev-context" type="number" placeholder="32768" /></div><div class="form-row" style="flex:1;"><label for="mev-tools">Tool support summary</label><input class="input" id="mev-tools" placeholder="structured tools supported" /></div></div>
    <label class="small muted" style="display:block;"><input type="checkbox" id="mev-source-ok" /> Candidate source/identity verified</label>
    <label class="small muted" style="display:block;"><input type="checkbox" id="mev-license-ok" /> License suitability confirmed</label>
    <label class="small muted" style="display:block;"><input type="checkbox" id="mev-storage-ok" /> Required storage verified available</label>
    <div class="form-actions"><button class="btn" id="mev-cancel">Cancel</button><button class="btn primary" id="mev-save">Create review</button></div>`);
  $('#mev-cancel').onclick = closeModal;
  $('#mev-save').onclick = async () => {
    try {
      await post('/api/v1/model-evolution/reviews', { taskCategory: $('#mev-category').value, championIdentifier: $('#mev-champ').value.trim(), championVersion: $('#mev-champ-v').value.trim() || null, candidateIdentifier: $('#mev-cand').value.trim(), candidateVersion: $('#mev-cand-v').value.trim() || null, candidateSource: $('#mev-source').value.trim() || null, licenseName: $('#mev-license').value.trim() || null, licenseSuitable: $('#mev-license-ok').checked, sourceVerified: $('#mev-source-ok').checked, storageVerified: $('#mev-storage-ok').checked, compatibility: $('#mev-compat').value, contextWindow: $('#mev-context').value ? Number($('#mev-context').value) : null, toolSupport: $('#mev-tools').value.trim() || null });
      closeModal(); await loadModelEvolution(); toast('Challenger review created.');
    } catch (error) { toast(error.message); }
  };
  $('#mev-champ').focus();
}
function openModelMeasureModal(reviewId) {
  openModal(`<h2 id="v3-modal-title">Add measured results</h2><p>Record champion and challenger measurements for the required metrics. Evidence is required. Latency and memory are lower-is-better.</p>
    ${MODEL_REQ_METRICS.map(([m, label]) => `<div class="row"><div class="form-row" style="flex:1;"><label for="mm-${m}-c">${esc(label)} — champion</label><input class="input" id="mm-${m}-c" type="number" step="any" /></div><div class="form-row" style="flex:1;"><label for="mm-${m}-n">${esc(label)} — challenger</label><input class="input" id="mm-${m}-n" type="number" step="any" /></div></div>`).join('')}
    <div class="form-row"><label for="mm-evidence">Measured evidence reference / notes (required)</label><textarea class="input" id="mm-evidence" rows="2" placeholder="Benchmark run id, sample count and measured output summary"></textarea></div>
    <div class="form-row"><label for="mm-sample">Sample size (optional)</label><input class="input" id="mm-sample" type="number" min="1" /></div>
    <div class="form-actions"><button class="btn" id="mm-cancel">Cancel</button><button class="btn primary" id="mm-save">Save measurements</button></div>`);
  $('#mm-cancel').onclick = closeModal;
  $('#mm-save').onclick = async () => {
    const evidence = $('#mm-evidence').value.trim(); if (!evidence) { toast('Evidence is required.'); return; }
    const sampleRaw = $('#mm-sample').value.trim(); let count = 0;
    try {
      for (const [m] of MODEL_REQ_METRICS) {
        const a = document.getElementById('mm-' + m + '-c').value, b = document.getElementById('mm-' + m + '-n').value;
        if (a === '' || b === '') continue;
        await post(`/api/v1/model-evolution/reviews/${encodeURIComponent(reviewId)}/measurements`, { metric: m, championValue: Number(a), candidateValue: Number(b), evidence, sampleSize: sampleRaw ? Number(sampleRaw) : null });
        count++;
      }
      if (!count) { toast('Enter at least one measured pair.'); return; }
      closeModal(); await loadModelEvolution(); toast(`Recorded ${count} measurement(s).`);
    } catch (error) { toast(error.message); }
  };
}

async function diagnoseShall() {
  try {
    const d = await api('/api/v1/health/diagnose' + projectQuery());
    const checks = d.checks.map((c) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title"><span class="badge ${c.status === 'ok' ? 'green' : c.status === 'warning' ? 'orange' : c.status === 'critical' ? 'red' : 'neutral'}">${esc(c.status)}</span> ${esc(c.label)}</div><div class="criterion-evidence">${esc(c.detail)}</div></div></div>`).join('');
    const repairs = d.repairs.length ? d.repairs.map((r) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title">${esc(r.title)}</div><div class="criterion-evidence">${esc(r.detail)} · ${esc(r.execution)}</div></div></div>`).join('') : '<div class="muted small">No repair suggestions.</div>';
    const policy = d.repairPolicy || {};
    const repairControls = policy.ownerEnabled ? `<div class="card" style="margin-top:8px;"><strong>Owner-approved repair plan</strong><p class="muted small">Explicit plan first; apply requires confirm and is audited. No automatic repairs, deletion or overwrite.</p><label class="small"><input type="checkbox" id="hrp-requeue" checked /> Requeue expired/stale running leases</label><label class="small" style="display:block;margin-top:4px;"><input type="checkbox" id="hrp-refresh" ${policy.backupRunnerConfigured ? '' : 'disabled'} /> Refresh stale backup${policy.backupRunnerConfigured ? '' : ' (backup runner not configured)'}</label><div class="form-row" style="margin-top:6px;"><label for="hrp-reason">Reason</label><input class="input" id="hrp-reason" maxlength="1000" placeholder="Why this repair is needed" /></div><div class="row"><button class="btn" id="hrp-preview">Preview plan</button><button class="btn primary" id="hrp-plan">Create executable plan…</button></div><div id="hrp-result" role="region" aria-live="polite"></div></div>` : `<div class="muted small" style="margin-top:8px;">Repairs are disabled (diagnose-only). Enable with SHALL_ENABLE_HEALTH_REPAIRS=1 and a backup runner before creating owner plans.</div>`;
    openModal(`<h2 id="v3-modal-title">Diagnose Shall — ${esc(d.status)}</h2><p>${esc(d.policy)}</p><div class="muted small">Project scope: ${esc(d.projectId || 'all projects')} · diagnosed ${esc(fmtTime(d.diagnosedAt))}</div><div class="section-heading muted small" style="margin-top:8px;">Checks</div>${checks}<div class="section-heading muted small" style="margin-top:10px;">Repair suggestions</div>${repairs}${repairControls}<div class="form-actions"><button class="btn primary" id="diagnose-close">Close</button></div>`);
    $('#diagnose-close').onclick = closeModal;
    if (policy.ownerEnabled) {
      const runRepair = async (dryRun) => {
        const actions = []; if ($('#hrp-requeue')?.checked) actions.push('requeue_stale_leases'); if ($('#hrp-refresh')?.checked) actions.push('refresh_backup');
        if (!actions.length) { toast('Choose at least one repair action.'); return; }
        try {
          const plan = await post('/api/v1/health/repairs/plans', { projectId: state.projectId || null, actions, reason: $('#hrp-reason')?.value.trim() || '', dryRun });
          const box = $('#hrp-result'); if (!box) return;
          box.innerHTML = `<div class="section-heading muted small" style="margin-top:8px;">${dryRun ? 'Preview' : 'Plan'} · ${esc(plan.status)}${plan.planId ? ' · ' + esc(plan.planId) : ''}</div><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:26vh;overflow:auto;">${esc(JSON.stringify(plan, null, 2))}</pre>${plan.persisted ? `<div class="row" style="margin-top:6px;"><button class="btn small primary" id="hrp-apply">Apply plan now…</button><button class="btn small ghost" id="hrp-rollback">Rollback…</button></div>` : ''}`;
          if (plan.persisted) {
            const bindRollback = () => {
              const btn = $('#hrp-rollback'); if (!btn) return;
              btn.onclick = async () => {
                if (!confirm('Roll back this repair plan? Only untouched requeued rows are restored; backups are append-only.')) return;
                try {
                  const rolled = await post(`/api/v1/health/repairs/${encodeURIComponent(plan.planId)}/rollback`, { confirm: true, reason: $('#hrp-reason')?.value.trim() || '' });
                  toast('Repair rollback recorded.');
                  const b = $('#hrp-result'); if (b) b.innerHTML = `<div class="section-heading muted small" style="margin-top:8px;">Rollback result · ${esc(rolled.status || 'recorded')}</div><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:26vh;overflow:auto;">${esc(JSON.stringify(rolled, null, 2))}</pre>`;
                } catch (error) { toast(error.message); }
              };
            };
            bindRollback();
            $('#hrp-apply').onclick = async () => {
              if (!confirm('Apply this repair plan now? It will requeue stale leases using compare-and-swap and write an audit record.')) return;
              try {
                const applied = await post(`/api/v1/health/repairs/${encodeURIComponent(plan.planId)}/apply`, { confirm: true, reason: $('#hrp-reason')?.value.trim() || '' });
                toast('Repair plan apply recorded.');
                const b = $('#hrp-result'); if (b) b.innerHTML = `<div class="section-heading muted small" style="margin-top:8px;">Apply result · ${esc(applied.status || 'recorded')}</div><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:26vh;overflow:auto;">${esc(JSON.stringify(applied, null, 2))}</pre><div class="row" style="margin-top:6px;"><button class="btn small ghost" id="hrp-rollback">Rollback…</button></div>`;
                bindRollback();
              } catch (error) { toast(error.message); }
            };
          }
        } catch (error) { toast(error.message); }
      };
      $('#hrp-preview').onclick = () => runRepair(true);
      $('#hrp-plan').onclick = () => runRepair(false);
    }
  } catch (error) { toast(error.message); }
}

// V6.3 Diagnose Shall — the pure ten-check runtime evaluator report.
const RUNTIME_DIAGNOSTIC_BADGES = { pass: 'green', warn: 'orange', fail: 'red', untested: 'neutral' };
const RUNTIME_DIAGNOSTIC_LABELS = { pass: 'Pass', warn: 'Warning', fail: 'Fail', untested: 'Untested' };
let runtimeDiagnosticsRequest = 0;

function renderRuntimeDiagnostics(report) {
  const overall = report?.overall || {};
  const counts = report?.counts || {};
  const overallBadge = overall.status === 'ready' ? 'green' : overall.status === 'needs_attention' ? 'orange' : 'neutral';
  const overallLabel = overall.label || (overall.status === 'ready' ? 'Ready' : overall.status === 'needs_attention' ? 'Needs attention' : 'Untested');
  const checks = Array.isArray(report?.checks) ? report.checks : [];
  const checkHtml = checks.map((check) => {
    const status = Object.prototype.hasOwnProperty.call(RUNTIME_DIAGNOSTIC_LABELS, check.status) ? check.status : 'untested';
    const remediation = check.remediation && typeof check.remediation === 'object'
      ? `<div class="criterion-evidence" style="margin-top:4px;"><strong>${esc(check.remediation.summary || 'Manual follow-up')}</strong>${(Array.isArray(check.remediation.steps) ? check.remediation.steps : []).map((step) => `<div>• ${esc(step)}</div>`).join('')}<div class="muted small">Manual action only — diagnostics never applies it automatically.</div></div>` : '';
    const details = check.details && Object.keys(check.details).length
      ? `<details class="small" style="margin-top:4px;"><summary class="muted" style="cursor:pointer;">Observed facts</summary><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:22vh;overflow:auto;">${esc(JSON.stringify(check.details, null, 2))}</pre></details>` : '';
    return `<div class="criterion" style="margin-top:6px;"><div class="criterion-main"><div class="criterion-title"><span class="badge ${RUNTIME_DIAGNOSTIC_BADGES[status]}">${esc(RUNTIME_DIAGNOSTIC_LABELS[status])}</span> ${esc(check.title || check.id || '')}</div><div class="criterion-evidence">${esc(check.summary || '')}</div>${remediation}${details}</div></div>`;
  }).join('') || '<div class="muted small">No checks were returned.</div>';
  const limits = Array.isArray(report?.limits) ? report.limits : [];
  return `<div class="row" style="flex-wrap:wrap;gap:6px;"><span class="badge ${overallBadge}">${esc(overallLabel)}</span><span class="badge neutral">Pass ${esc(counts.pass ?? 0)}</span><span class="badge orange">Warning ${esc(counts.warn ?? 0)}</span><span class="badge red">Fail ${esc(counts.fail ?? 0)}</span><span class="badge neutral">Untested ${esc(counts.untested ?? 0)}</span><span class="muted small">Captured ${esc(fmtTime(report?.capturedAt))}</span></div><p style="margin-top:6px;">${esc(overall.summary || 'No summary was returned.')}</p><div class="muted small">Read-only. Nothing is started, stopped, repaired or restarted from this panel.</div><div class="section-heading muted small" style="margin-top:8px;">Checks</div>${checkHtml}<div class="muted small" style="margin-top:8px;">Untested means the evidence was not observed by this runtime. It is not a pass.</div>${limits.length ? `<details class="small" style="margin-top:8px;"><summary class="muted" style="cursor:pointer;">Report limits</summary>${limits.map((limit) => `<div class="muted small">• ${esc(limit)}</div>`).join('')}</details>` : ''}`;
}

function openRuntimeDiagnostics() {
  runtimeDiagnosticsRequest += 1;
  openModal(`<h2 id="v3-modal-title">Runtime diagnostics</h2><p class="muted small">Read-only checks collected by this local runtime. Nothing is started, stopped, repaired or restarted from this panel.</p><div id="runtime-diagnostics-body" role="region" aria-live="polite"><div class="muted small">Collecting read-only runtime facts…</div></div><div class="form-actions"><button class="btn" id="runtime-diagnostics-refresh">Refresh</button><button class="btn primary" id="runtime-diagnostics-close">Close</button></div>`);
  $('#runtime-diagnostics-close').onclick = closeModal;
  $('#runtime-diagnostics-refresh').onclick = () => refreshRuntimeDiagnostics();
  refreshRuntimeDiagnostics();
}
async function refreshRuntimeDiagnostics() {
  const requestId = ++runtimeDiagnosticsRequest;
  const body = $('#runtime-diagnostics-body'); if (!body) return;
  body.innerHTML = '<div class="muted small">Collecting read-only runtime facts…</div>';
  try {
    const report = await api('/api/v1/runtime/diagnostics');
    if (requestId !== runtimeDiagnosticsRequest) return;
    const box = $('#runtime-diagnostics-body');
    if (box) box.innerHTML = renderRuntimeDiagnostics(report);
  } catch (error) {
    if (requestId !== runtimeDiagnosticsRequest) return;
    const box = $('#runtime-diagnostics-body');
    if (box) box.innerHTML = `<div class="badge red">Unavailable</div><p class="muted small">${esc(error.message || 'Runtime diagnostics could not be collected.')}</p>`;
  }
}

const VARIANT_TYPES = ['ui_design','architecture_design','code_implementation','performance_optimization','product_workflow','documentation','business_proposal'];
const VARIANT_METRICS = ['visual_quality','usability','accessibility','functional_correctness','acceptance_criteria','performance','maintainability','component_reuse','test_coverage','implementation_complexity','incremental_cost','execution_time'];
async function loadVariants() {
  const data = await api('/api/v1/variants/groups' + projectQuery());
  const groups = data.groups || []; state.variantGroups = groups;
  const cards = groups.length ? groups.map((g) => `<div class="card" style="margin-bottom:10px;">
      <div class="row"><span class="status st-${g.status === 'selected' ? 'done' : 'in_progress'}">${esc(g.status)}</span><span class="badge neutral">${esc(g.variantType)}</span><strong style="flex:1;">${esc(g.title)}</strong></div>
      <div class="muted small" style="margin-top:5px;">${esc(g.objective)}</div>
      ${g.variants.map((v) => `<div class="criterion" style="margin-top:6px;"><div class="criterion-main"><div class="criterion-title">${esc(v.label)} ${v.status === 'selected' ? '<span class="badge green">selected</span>' : v.status === 'rejected' ? '<span class="badge red">rejected</span>' : ''}</div><div class="criterion-evidence">${esc(v.agentName || 'agent not specified')} · ${esc(v.providerName || 'provider not specified')} · branch ${esc(v.branch || '—')} · worktree ${esc(v.worktreeId || '—')}</div><div class="row" style="margin-top:4px;">${v.measurements.map((m) => `<span class="badge ${m.subjective ? 'orange' : 'blue'}">${esc(m.metric)} ${esc(m.value)}${m.unit ? ' ' + esc(m.unit) : ''}${m.subjective ? ' · subjective' : ''}</span>`).join('') || '<span class="muted small">No measurements yet.</span>'}</div></div>${g.status === 'draft' || g.status === 'comparing' ? `<div class="row" style="margin-top:4px;"><button class="btn small" data-variant-measure="${esc(v.id)}">+ Measurement</button>${v.status === 'rejected' ? '' : `<button class="btn small primary" data-variant-select="${esc(v.id)}">Select…</button>`}</div>` : ''}</div>`).join('') || '<div class="muted small">No candidate variants yet.</div>'}
      <div class="row" style="margin-top:8px;">${g.status === 'draft' || g.status === 'comparing' ? `<button class="btn small" data-variant-add="${esc(g.id)}">+ Add variant</button>` : ''}<button class="btn small" data-variant-compare="${esc(g.id)}">Compare</button><button class="btn small" data-variant-preview="${esc(g.id)}">Preview</button><button class="btn small" data-variant-diff="${esc(g.id)}">Diff</button><button class="btn small" data-variant-readiness="${esc(g.id)}">Readiness</button><button class="btn small" data-variant-plan="${esc(g.id)}">Worktree plan</button></div>
      ${g.decisions.length ? `<details style="margin-top:6px;"><summary class="small muted">Decisions (${g.decisions.length})</summary>${g.decisions.map((d) => `<div class="muted small" style="margin-top:3px;"><strong>${esc(d.action)}</strong> · ${esc(d.reason)} · ${esc(d.actor)} · ${esc(fmtTime(d.createdAt))}</div>`).join('')}</details>` : ''}
    </div>`).join('') : '<div class="empty"><h3>No variant groups yet</h3><p>Compare multiple independent implementations side by side with actual measurements. Selection is recorded; no branch is merged automatically.</p></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Variants</h2><p>Parallel candidates with isolated worktrees/branches. Compare actual measured criteria; subjective metrics are flagged. No aggregate score or automatic merge.</p></div><button class="btn primary" data-variant-new>＋ New variant group</button></div>${cards}</div>`;
}
function openVariantGroupModal() {
  openModal(`<h2 id="v3-modal-title">New variant group</h2><p>Define the shared objective. Add independent candidates, then record actual measurements.</p>
    <div class="form-row"><label for="vg-title">Title</label><input class="input" id="vg-title" placeholder="Provider onboarding variants" maxlength="240" /></div>
    <div class="form-row"><label for="vg-objective">Objective</label><textarea class="input" id="vg-objective" rows="2"></textarea></div>
    <div class="form-row"><label for="vg-type">Variant type</label><select class="select" id="vg-type">${VARIANT_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('')}</select></div>
    <div class="form-actions"><button class="btn" id="vg-cancel">Cancel</button><button class="btn primary" id="vg-save">Create group</button></div>`);
  $('#vg-cancel').onclick = closeModal;
  $('#vg-save').onclick = async () => {
    if (!state.projectId) { toast('Select an explicit project first.'); return; }
    try { await post('/api/v1/variants/groups', { projectId: state.projectId, title: $('#vg-title').value.trim(), objective: $('#vg-objective').value.trim(), variantType: $('#vg-type').value }); closeModal(); await loadVariants(); toast('Variant group created.'); } catch (error) { toast(error.message); }
  };
  $('#vg-title').focus();
}
function openVariantAddModal(groupId) {
  openModal(`<h2 id="v3-modal-title">Add candidate variant</h2><p>Link an existing isolated worktree/branch if available. Never merge competitors automatically.</p>
    <div class="form-row"><label for="va-label">Label</label><input class="input" id="va-label" placeholder="A · concise" maxlength="120" /></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="va-agent">Agent</label><input class="input" id="va-agent" placeholder="agent-a" /></div><div class="form-row" style="flex:1;"><label for="va-provider">Provider</label><input class="input" id="va-provider" placeholder="local" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="va-branch">Branch</label><input class="input" id="va-branch" placeholder="variant/a" /></div><div class="form-row" style="flex:1;"><label for="va-worktree">Existing worktree id (optional)</label><input class="input" id="va-worktree" /></div></div>
    <div class="form-row"><label for="va-preview">Preview URL (optional)</label><input class="input" id="va-preview" placeholder="http://127.0.0.1:…" /></div>
    <div class="form-actions"><button class="btn" id="va-cancel">Cancel</button><button class="btn primary" id="va-save">Add variant</button></div>`);
  $('#va-cancel').onclick = closeModal;
  $('#va-save').onclick = async () => {
    try { await post(`/api/v1/variants/groups/${encodeURIComponent(groupId)}/items`, { label: $('#va-label').value.trim(), agentName: $('#va-agent').value.trim() || null, providerName: $('#va-provider').value.trim() || null, branch: $('#va-branch').value.trim() || null, worktreeId: $('#va-worktree').value.trim() || null, previewUrl: $('#va-preview').value.trim() || null }); closeModal(); await loadVariants(); toast('Candidate variant added.'); } catch (error) { toast(error.message); }
  };
  $('#va-label').focus();
}
function openVariantMeasureModal(variantId) {
  openModal(`<h2 id="v3-modal-title">Record measurement</h2><p>Evidence is required. Mark subjective metrics honestly; they are never treated as objective proof.</p>
    <div class="form-row"><label for="vm-metric">Metric</label><select class="select" id="vm-metric">${VARIANT_METRICS.map((m) => `<option value="${m}">${m}</option>`).join('')}</select></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="vm-value">Value</label><input class="input" id="vm-value" type="number" step="any" /></div><div class="form-row" style="flex:1;"><label for="vm-unit">Unit</label><input class="input" id="vm-unit" placeholder="/10, %, ms, points" /></div></div>
    <label class="small muted"><input type="checkbox" id="vm-subjective" /> Subjective assessment</label>
    <div class="form-row"><label for="vm-evidence">Evidence</label><textarea class="input" id="vm-evidence" rows="2" placeholder="Synthetic walkthrough results, test run, screenshot evidence…"></textarea></div>
    <div class="form-actions"><button class="btn" id="vm-cancel">Cancel</button><button class="btn primary" id="vm-save">Save measurement</button></div>`);
  $('#vm-cancel').onclick = closeModal;
  $('#vm-save').onclick = async () => {
    try { await post(`/api/v1/variants/items/${encodeURIComponent(variantId)}/measurements`, { metric: $('#vm-metric').value, value: Number($('#vm-value').value), unit: $('#vm-unit').value.trim() || null, subjective: $('#vm-subjective').checked, evidence: $('#vm-evidence').value.trim() }); closeModal(); await loadVariants(); toast('Measurement recorded.'); } catch (error) { toast(error.message); }
  };
  $('#vm-value').focus();
}
async function compareVariants(groupId) {
  try {
    const c = await api(`/api/v1/variants/groups/${encodeURIComponent(groupId)}/compare`);
    openModal(`<h2 id="v3-modal-title">Variant comparison — ${esc(c.title)}</h2><p>${esc(c.policy)}</p><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:10px;max-height:55vh;overflow:auto;">${esc(JSON.stringify(c, null, 2))}</pre><div class="form-actions"><button class="btn primary" id="variant-compare-close">Close</button></div>`);
    $('#variant-compare-close').onclick = closeModal;
  } catch (error) { toast(error.message); }
}
function variantIssueList(items, empty = 'None recorded.') {
  const list = Array.isArray(items) ? items : [];
  return list.length ? `<ul class="small" style="margin:5px 0 0;padding-left:18px;">${list.map((x) => `<li>${typeof x === 'string' ? esc(x) : `<code>${esc(x.code || '')}</code> ${esc(x.message || '')}`}</li>`).join('')}</ul>` : `<div class="muted small">${esc(empty)}</div>`;
}
async function openVariantPreview(groupId) {
  try {
    const q = new URLSearchParams(); if (state.projectId) q.set('projectId', state.projectId);
    const p = await api(`/api/v1/variants/groups/${encodeURIComponent(groupId)}/preview?${q.toString()}`);
    const variants = Array.isArray(p.variants) ? p.variants : [];
    const cards = variants.length ? variants.map((v) => {
      const wt = v.worktree || {}; const source = v.source || {}; const preview = v.preview || {}; const ev = v.evidence || {};
      return `<div class="card" style="margin-bottom:8px;">
        <div class="row"><span class="badge neutral">${esc(v.status || '—')}</span><strong style="flex:1;">${esc(v.label || v.id || '—')}</strong></div>
        <div class="muted small" style="margin-top:3px;">${esc(v.agentName || 'agent not specified')} · ${esc(v.providerName || 'provider not specified')}</div>
        <div class="muted small">Source: branch ${esc(source.branch || '—')} · commit ${esc(source.commitRef || '—')} · worktree ${esc(source.worktreeId || '—')}</div>
        <div class="muted small">Worktree: linked ${wt.linked ? 'yes' : 'no'} · exists ${wt.exists ? 'yes' : 'no'} · state ${esc(wt.state || '—')} · active ${wt.active ? 'yes' : 'no'} · repository ${esc(wt.repositoryName || '—')} · branch match ${wt.branchMatches ? 'yes' : 'no'} · project match ${wt.projectMatches ? 'yes' : 'no'}</div>
        <div class="muted small">Preview: ${preview.recorded ? 'URL recorded' : 'not recorded'} · runtime checked ${preview.runtimeChecked ? 'yes' : 'no'}${preview.url ? ' · ' + esc(preview.url) : ''}</div>
        <div class="row" style="margin-top:5px;"><span class="badge ${ev.evidenceComplete ? 'green' : 'orange'}">evidence ${ev.evidenceComplete ? 'complete' : 'incomplete'}</span><span class="badge neutral">${esc(ev.measurementCount ?? 0)} measurements</span></div>
        <div class="muted small">Recorded metrics: ${esc((ev.recordedMetrics || []).join(', ') || 'none')} · missing: ${esc((ev.missingMetrics || []).join(', ') || 'none')}</div>
        <div class="muted small">Required metrics: ${esc((ev.requiredMetrics || []).join(', ') || 'none')} · missing required: ${esc((ev.missingRequiredMetrics || []).join(', ') || 'none')}</div>
        <div class="small" style="margin-top:5px;"><strong>Recorded-evidence gaps</strong>${variantIssueList(v.gaps, 'No recorded-evidence gaps.')}</div>
      </div>`;
    }).join('') : '<div class="muted small">No candidate variants in this group.</div>';
    openWideModal(`<h2 id="v3-modal-title">Variant preview — ${esc(p.title || 'Variant group')}</h2>
      <p><strong>Recorded evidence only — no browser preview was executed or verified.</strong> The URL and runtime status are recorded metadata, not live facts.</p>
      <div class="row"><span class="status st-${p.status === 'selected' ? 'done' : 'in_progress'}">${esc(p.status || '—')}</span><span class="badge neutral">${esc(p.variantType || '—')}</span><span class="muted small">generated from ${esc(p.generatedFrom || 'recorded metadata')}</span></div>
      <div class="muted small" style="margin:6px 0 8px;">${esc(p.policy || 'Deterministic summary of recorded metadata and measurements only.')}</div>
      ${cards}<div class="form-actions"><button class="btn primary" id="variant-preview-close">Close</button></div>`);
    $('#variant-preview-close').onclick = closeModal;
  } catch (error) { toast(error.message); }
}
function variantDiffHtml(d) {
  const s = d.summary || {};
  const metricDiffs = Array.isArray(d.metricDiffs) ? d.metricDiffs : [];
  const sideText = (side) => side ? `${side.value ?? '—'}${side.unit ? ' ' + side.unit : ''}` : '—';
  const rows = metricDiffs.map((m) => {
    const compared = m.status === 'compared';
    const statusClass = compared ? 'green' : m.status === 'unit_mismatch' || m.status === 'direction_mismatch' ? 'red' : 'orange';
    return `<tr><td><code>${esc(m.metric || '—')}</code>${m.subjective ? ' <span class="badge orange">subjective</span>' : ''}</td><td><span class="badge ${statusClass}">${esc(m.status || '—')}</span></td><td>${esc(sideText(m.base))}</td><td>${esc(sideText(m.candidate))}</td><td>${compared ? esc(m.delta ?? '—') : '—'}</td><td>${compared ? esc(m.better ?? '—') : 'not comparable'}</td></tr>`;
  }).join('');
  const missing = d.missingEvidence || {};
  const metadata = Array.isArray(d.metadataDiff) ? d.metadataDiff : [];
  const metadataRows = metadata.map((m) => `<tr><td><code>${esc(m.field || '—')}</code></td><td>${esc(m.base ?? '—')}</td><td>${esc(m.candidate ?? '—')}</td><td>${m.changed ? 'changed' : 'same'}</td></tr>`).join('');
  const previews = d.previews || {};
  return `<div class="row" style="margin-top:8px;"><span class="badge green">compared ${esc(s.compared ?? 0)}</span><span class="badge neutral">missing base ${esc(s.missingBase ?? 0)}</span><span class="badge neutral">missing candidate ${esc(s.missingCandidate ?? 0)}</span><span class="badge neutral">missing both ${esc(s.missingBoth ?? 0)}</span><span class="badge orange">unit mismatch ${esc(s.unitMismatch ?? 0)}</span><span class="badge orange">direction mismatch ${esc(s.directionMismatch ?? 0)}</span></div>
    <div class="muted small" style="margin-top:5px;">${esc(d.base?.label || 'Base')} → ${esc(d.candidate?.label || 'Candidate')} · required metrics: ${esc((d.requiredMetrics || []).join(', ') || 'none recorded')}</div>
    ${metricDiffs.length ? `<div style="overflow-x:auto;margin-top:8px;"><table class="cmp"><thead><tr><th>Metric</th><th>Status</th><th>Base</th><th>Candidate</th><th>Delta</th><th>Better</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="muted small" style="margin-top:8px;">No metric rows are in scope for this comparison.</div>'}
    <div class="card" style="margin-top:8px;"><strong>Missing evidence</strong><div class="muted small" style="margin-top:4px;">Base: ${esc((missing.base || []).join(', ') || 'none')} · Candidate: ${esc((missing.candidate || []).join(', ') || 'none')}</div></div>
    ${metadata.length ? `<details style="margin-top:7px;"><summary class="small muted">Metadata comparison (${metadata.length})</summary><div style="overflow-x:auto;"><table class="cmp"><thead><tr><th>Field</th><th>Base</th><th>Candidate</th><th>State</th></tr></thead><tbody>${metadataRows}</tbody></table></div></details>` : ''}
    <div class="muted small" style="margin-top:7px;">Preview runtime check: ${esc(previews.runtimeCheck || 'not_performed')} · source diff performed: ${d.sourceDiff?.performed ? 'yes' : 'no'}${d.sourceDiff?.reason ? ' — ' + esc(d.sourceDiff.reason) : ''}</div>
    <div class="muted small" style="margin-top:4px;">${esc(d.policy || 'Deterministic recorded-data comparison only.')}</div>`;
}
function openVariantDiff(groupId) {
  const group = (state.variantGroups || []).find((g) => g.id === groupId);
  const variants = Array.isArray(group?.variants) ? group.variants : [];
  if (!group || variants.length < 2) { toast('At least two variants are required for a recorded-evidence diff.'); return; }
  const candidate = variants.some((v) => v.id === group.selectedVariantId) ? group.selectedVariantId : variants[1].id;
  const base = variants.find((v) => v.id !== candidate)?.id || variants[0].id;
  const options = (selectedId) => variants.map((v) => `<option value="${esc(v.id)}" ${v.id === selectedId ? 'selected' : ''}>${esc(v.label)} · ${esc(v.status)}</option>`).join('');
  openWideModal(`<h2 id="v3-modal-title">Variant diff — ${esc(group.title)}</h2>
    <p>Deterministic comparison of recorded measurements and metadata only. No source files are diffed, no git command is executed and no candidate is automatically adopted.</p>
    <div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr));">
      <div class="form-row"><label for="variant-diff-base">Base variant</label><select class="select" id="variant-diff-base">${options(base)}</select></div>
      <div class="form-row"><label for="variant-diff-candidate">Candidate variant</label><select class="select" id="variant-diff-candidate">${options(candidate)}</select></div>
      <div class="form-row"><label for="variant-diff-metrics">Required metrics (optional, comma-separated)</label><input class="input" id="variant-diff-metrics" placeholder="usability,test_coverage" /></div>
    </div>
    <div class="row"><button class="btn primary" id="variant-diff-run">Show diff</button><span class="muted small">Missing or incomparable measurements never produce a winner.</span></div>
    <div id="variant-diff-result" role="region" aria-live="polite"></div>
    <div class="form-actions"><button class="btn" id="variant-diff-close">Close</button></div>`);
  $('#variant-diff-close').onclick = closeModal;
  $('#variant-diff-run').onclick = async () => {
    const baseVariantId = $('#variant-diff-base')?.value; const candidateVariantId = $('#variant-diff-candidate')?.value; const metricsRaw = $('#variant-diff-metrics')?.value.trim() || '';
    const q = new URLSearchParams(); if (state.projectId) q.set('projectId', state.projectId); q.set('baseVariantId', baseVariantId || ''); if (candidateVariantId) q.set('candidateVariantId', candidateVariantId); if (metricsRaw) q.set('requiredMetrics', metricsRaw);
    try {
      const d = await api(`/api/v1/variants/groups/${encodeURIComponent(groupId)}/diff?${q.toString()}`);
      const box = $('#variant-diff-result'); if (box) box.innerHTML = variantDiffHtml(d);
    } catch (error) { toast(error.message); }
  };
}
async function openVariantReadiness(groupId) {
  try {
    const q = new URLSearchParams(); if (state.projectId) q.set('projectId', state.projectId);
    const r = await api(`/api/v1/variants/groups/${encodeURIComponent(groupId)}/adoption-readiness?${q.toString()}`);
    const checks = Array.isArray(r.checks) ? r.checks : [];
    const checkRows = checks.map((c) => `<tr><td><code>${esc(c.id || '—')}</code></td><td><span class="badge ${c.status === 'pass' ? 'green' : c.status === 'warn' ? 'orange' : 'red'}">${esc(c.status || '—')}</span></td><td>${esc(c.message || '')}</td></tr>`).join('');
    const target = r.target;
    const steps = Array.isArray(r.manualSteps) ? r.manualSteps : [];
    openWideModal(`<h2 id="v3-modal-title">Recorded-evidence readiness — ${esc(r.title || 'Variant group')}</h2>
      <p><strong>Human-led review only — this gate is not merge or adoption approval.</strong> No conflicts were checked, no tests or commits were verified, and nothing is merged, adopted or changed.</p>
      <div class="row"><span class="badge ${r.ready ? 'green' : 'red'}">${esc(r.status || (r.ready ? 'ready_for_manual_adoption' : 'blocked'))}</span><span class="badge orange">manual only</span><span class="muted small">required metrics source: ${esc(r.requiredMetricsSource || '—')}</span></div>
      <div class="muted small" style="margin-top:5px;">Target: ${target ? `${esc(target.label || target.id)} · ${esc(target.status || '—')} · branch ${esc(target.branch || '—')} · commit ${esc(target.commitRef || '—')} · ${esc(target.measurementCount ?? 0)} measurement(s)` : 'none selected'}</div>
      <div class="row" style="margin-top:6px;">${(r.requiredMetrics || []).length ? (r.requiredMetrics || []).map((m) => `<span class="badge neutral">${esc(m)}</span>`).join('') : '<span class="muted small">No required metrics recorded.</span>'}</div>
      <div class="card" style="margin-top:8px;"><strong>Blockers (${(r.blockers || []).length})</strong>${variantIssueList(r.blockers, 'No blockers recorded.')}<strong style="display:block;margin-top:8px;">Warnings (${(r.warnings || []).length})</strong>${variantIssueList(r.warnings, 'No warnings recorded.')}</div>
      ${checkRows ? `<div class="card" style="margin-top:8px;overflow-x:auto;"><table class="cmp"><thead><tr><th>Check</th><th>Status</th><th>Message</th></tr></thead><tbody>${checkRows}</tbody></table></div>` : ''}
      <div class="card" style="margin-top:8px;"><strong>Manual steps — human · not executed</strong>${steps.length ? `<ol class="small" style="margin:5px 0 0;padding-left:20px;">${steps.map((s) => `<li>${esc(s.action || '')} <span class="muted">— ${esc(s.performedBy || 'human')} · executed ${s.executed ? 'yes' : 'no'}</span></li>`).join('')}</ol>` : '<div class="muted small">No manual steps returned.</div>'}<div class="muted small" style="margin-top:7px;">Integrity aid, not authorization: plan digest <code>${esc(r.planDigest || '—')}</code> (${esc(r.planDigestAlgorithm || 'sha256')}).</div></div>
      <div class="muted small" style="margin-top:7px;">${esc(r.policy || 'Recorded-evidence gate only. No real preview rendering, source diff, worktree operation or merge execution is performed.')}</div>
      <div class="form-actions"><button class="btn primary" id="variant-readiness-close">Close</button></div>`);
    $('#variant-readiness-close').onclick = closeModal;
  } catch (error) { toast(error.message); }
}
function variantWorktreePlanModalHtml(plan, selectedRepositoryId = '', worktreeRoot = '') {
  const repositories = Array.isArray(plan.repositoryOptions) && plan.repositoryOptions.length ? plan.repositoryOptions : (plan.repository ? [{ id: plan.repository.id, name: plan.repository.name }] : []);
  const repoId = selectedRepositoryId || plan.repository?.id || '';
  const branch = plan.branch || {}; const path = plan.worktreePath || {}; const preview = plan.preview || {};
  const branchConflicts = branch.conflicts || {};
  const branchConflictItems = [...(branchConflicts.variants || []).map((v) => ({ code: 'variant', message: `${v.label || v.id}` })), ...(branchConflicts.worktrees || []).map((w) => ({ code: 'worktree', message: `${w.id} · ${w.state}` }))];
  const pathConflicts = (path.conflicts || []).map((w) => ({ code: 'worktree', message: `${w.id} · ${w.state}` }));
  const existing = plan.existingWorktree ? `<details style="margin-top:7px;"><summary class="small muted">Existing worktree link</summary><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:25vh;overflow:auto;">${esc(JSON.stringify(plan.existingWorktree, null, 2))}</pre></details>` : '';
  return `<h2 id="v3-modal-title">Worktree plan — ${esc(plan.label || plan.variantId || 'Variant')}</h2>
    <p><strong>Suggestion only — nothing created; filesystem/git not checked.</strong> These are deterministic sanitized metadata suggestions, not a branch checkout, relink or execution.</p>
    <div class="row"><span class="badge ${plan.ready ? 'green' : 'red'}">${plan.ready ? 'ready for manual worktree creation' : 'blocked'}</span><span class="badge neutral">${esc(plan.action || '—')}</span>${plan.alreadyLinked ? '<span class="badge orange">existing link</span>' : ''}<span class="muted small">branch collision: ${branch.collision ? 'yes' : 'no'} · path collision: ${path.collision ? 'yes' : 'no'}</span></div>
    <div class="setting-grid" style="margin-top:8px;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));">
      <div class="card"><div class="muted small">Suggested branch</div><code>${esc(branch.suggested || '—')}</code><div class="muted small">source: ${esc(branch.source || '—')}</div><div class="small" style="margin-top:4px;"><strong>Branch conflicts</strong>${variantIssueList(branchConflictItems, 'No recorded branch conflicts.')}</div></div>
      <div class="card"><div class="muted small">Suggested worktree path</div><code>${esc(path.suggested || 'Unavailable')}</code><div class="muted small">root: ${esc(path.root || '—')} · source: ${esc(path.rootSource || '—')}</div><div class="small" style="margin-top:4px;"><strong>Path conflicts</strong>${variantIssueList(pathConflicts, 'No recorded path conflicts.')}</div></div>
    </div>
    <div class="card" style="margin-top:8px;"><strong>Blockers (${(plan.blockers || []).length})</strong>${variantIssueList(plan.blockers, 'No blockers recorded.')}<strong style="display:block;margin-top:8px;">Warnings (${(plan.warnings || []).length})</strong>${variantIssueList(plan.warnings, 'No warnings recorded.')}</div>
    <div class="muted small" style="margin-top:7px;">Commit ref: ${esc(plan.commitRef || '—')} · preview recorded: ${preview.recorded ? 'yes' : 'no'} · runtime checked: ${preview.runtimeChecked ? 'yes' : 'no'} · creates preview: ${preview.createsPreview ? 'yes' : 'no'}${preview.url ? ' · ' + esc(preview.url) : ''} · path checked on filesystem: ${path.checkedOnFilesystem ? 'yes' : 'no'}</div>
    ${existing}
    <div class="row" style="margin-top:9px;align-items:flex-end;">
      <div class="form-row" style="flex:1;min-width:180px;"><label for="variant-plan-repository">Repository</label><select class="select" id="variant-plan-repository"><option value="">Select repository…</option>${repositories.map((repo) => `<option value="${esc(repo.id)}" ${repo.id === repoId ? 'selected' : ''}>${esc(repo.name || repo.id)}</option>`).join('')}</select></div>
      <div class="form-row" style="flex:1;min-width:180px;"><label for="variant-plan-root">Worktree root (optional absolute POSIX path)</label><input class="input" id="variant-plan-root" value="${esc(worktreeRoot)}" placeholder="/absolute/path/.worktrees" /></div>
      <button class="btn" id="variant-plan-refresh" style="margin-bottom:10px;">Refresh plan</button>
    </div>
    <div class="muted small">${esc(plan.policy || 'Metadata-only plan. Checks are against recorded rows only, never the filesystem or git refs.')}</div>
    <div class="form-actions"><button class="btn primary" id="variant-plan-close">Close</button></div>`;
}
function bindVariantPlanModal(groupId) {
  $('#variant-plan-close').onclick = closeModal;
  $('#variant-plan-refresh').onclick = async () => {
    const repositoryId = $('#variant-plan-repository')?.value || ''; const worktreeRoot = $('#variant-plan-root')?.value.trim() || '';
    const q = new URLSearchParams(); if (state.projectId) q.set('projectId', state.projectId); if (repositoryId) q.set('repositoryId', repositoryId); if (worktreeRoot) q.set('worktreeRoot', worktreeRoot);
    try {
      const plan = await api(`/api/v1/variants/groups/${encodeURIComponent(groupId)}/worktree-plan?${q.toString()}`);
      const box = $('#v3-modal-box'); if (box) { box.innerHTML = variantWorktreePlanModalHtml(plan, repositoryId, worktreeRoot); box.focus({ preventScroll: true }); }
      bindVariantPlanModal(groupId);
    } catch (error) { toast(error.message); }
  };
}
async function openVariantWorktreePlan(groupId) {
  try {
    const q = new URLSearchParams(); if (state.projectId) q.set('projectId', state.projectId);
    const plan = await api(`/api/v1/variants/groups/${encodeURIComponent(groupId)}/worktree-plan?${q.toString()}`);
    openWideModal(variantWorktreePlanModalHtml(plan));
    bindVariantPlanModal(groupId);
  } catch (error) { toast(error.message); }
}

async function loadSynthetic() {
  if (!state.projectId) { $('#v3-view').innerHTML = '<div class="view-inner"><div class="empty"><h3>Select a project</h3><p>Synthetic personas and journey results are project-scoped.</p></div></div>'; return; }
  const [pData, rData, summary] = await Promise.all([
    api('/api/v1/synthetic/personas' + projectQuery()),
    api('/api/v1/synthetic/runs' + projectQuery()),
    api('/api/v1/synthetic/summary' + projectQuery()),
  ]);
  const personas = pData.personas || []; const runs = rData.runs || []; state.syntheticPersonas = personas;
  const personaCards = personas.length ? personas.map((p) => `<div class="card" style="margin-bottom:8px;"><div class="row"><span class="badge neutral">${esc(p.experienceLevel)}</span><strong style="flex:1;">${esc(p.name)}</strong><span class="muted small">${esc(p.role)}</span></div><div class="muted small" style="margin-top:4px;">${esc((p.goals || []).join(' · ') || 'No goals')} · ${esc(p.language)} · ${esc(p.device || 'device unspecified')}</div><div class="muted small">${p.accessibilityNeeds ? 'Accessibility: ' + esc(p.accessibilityNeeds) + ' · ' : ''}Permissions: ${esc((p.permissions || []).join(', ') || 'none recorded')} · Test data: ${esc(p.allowedTestData || 'not specified')}</div></div>`).join('') : '<div class="empty"><p>No synthetic personas for this project yet.</p></div>';
  const runCards = runs.length ? runs.map((r) => `<div class="card" style="margin-bottom:8px;"><div class="row"><span class="status st-${r.status === 'completed' ? (r.taskSuccess ? 'done' : 'blocked') : r.status === 'planned' ? 'in_progress' : 'pending'}">${esc(r.status)}</span><strong style="flex:1;">${esc(r.title)}</strong><span class="badge orange">synthetic only</span></div><div class="muted small" style="margin-top:4px;">${esc(r.personaName || r.personaId)} · ${esc(r.environment)}${r.applicationUrl ? ' · ' + esc(r.applicationUrl) : ''}</div>${r.status === 'completed' ? `<div class="muted small" style="margin-top:4px;">Task ${r.taskSuccess ? 'succeeded' : 'failed'} · ${esc(r.interactions)} interaction(s) · ${esc(r.durationMs)} ms · validation failures ${esc(r.validationFailures)} · nav issues ${esc(r.navigationIssues)} · missing feedback ${esc(r.missingFeedback)} · unnecessary steps ${esc(r.unnecessarySteps)}</div>${r.accessibilityIssues ? `<div class="muted small">Accessibility: ${esc(r.accessibilityIssues)}</div>` : ''}${r.evidence ? `<details style="margin-top:5px;"><summary class="small muted">Synthetic evidence</summary><div class="muted small" style="margin-top:4px;">${esc(r.evidence)}</div></details>` : ''}` : ''}${r.status === 'planned' ? `<div class="row" style="margin-top:6px;"><button class="btn small primary" data-synthetic-result="${esc(r.id)}">Record synthetic result…</button><button class="btn small" data-synthetic-journey="${esc(r.id)}">Journey…</button></div>` : ''}</div>`).join('') : '<div class="empty"><p>No synthetic journey runs yet.</p></div>';
  const rate = summary.taskSuccessRate ? `${summary.taskSuccessRate.numerator}/${summary.taskSuccessRate.denominator}` : '—';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Synthetic Journeys</h2><p>Configured personas and evidence-bearing synthetic journey results. These are explicitly not genuine human usability research or customer feedback.</p></div><div class="row"><button class="btn" data-synthetic-run-new>＋ New journey run</button><button class="btn primary" data-synthetic-persona-new>＋ New persona</button></div></div>
    <div class="card" style="margin-bottom:10px;"><strong>Summary:</strong> ${summary.personas} persona(s) · ${summary.totalRuns} run(s) · ${summary.completedRuns} completed · task success ${esc(rate)} · ${summary.plannedRuns} planned · mean ${esc(summary.meanInteractions ?? '—')} interaction(s) · ${esc(summary.meanDurationMs ?? '—')} ms. <span class="muted small">${esc(summary.note)}</span></div>
    <div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));"><div><div class="section-heading muted small">Personas</div>${personaCards}</div><div><div class="section-heading muted small">Journey runs</div>${runCards}</div></div></div>`;
}
function openSyntheticPersonaModal() {
  openModal(`<h2 id="v3-modal-title">New synthetic persona</h2><p>Define a role with explicit goals, accessibility needs, permissions and allowed synthetic test data.</p>
    <div class="row"><div class="form-row" style="flex:1;"><label for="sp-name">Persona name</label><input class="input" id="sp-name" placeholder="First-time clinic owner" /></div><div class="form-row" style="flex:1;"><label for="sp-role">Role</label><input class="input" id="sp-role" placeholder="Clinic owner" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="sp-exp">Experience</label><select class="select" id="sp-exp"><option value="novice">novice</option><option value="intermediate" selected>intermediate</option><option value="expert">expert</option></select></div><div class="form-row" style="flex:1;"><label for="sp-lang">Language</label><input class="input" id="sp-lang" value="en" /></div><div class="form-row" style="flex:1;"><label for="sp-device">Device</label><input class="input" id="sp-device" placeholder="desktop / mobile" /></div></div>
    <div class="form-row"><label for="sp-goals">Goals (one per line)</label><textarea class="input" id="sp-goals" rows="2"></textarea></div>
    <div class="form-row"><label for="sp-workflows">Expected workflows (one per line)</label><textarea class="input" id="sp-workflows" rows="2"></textarea></div>
    <div class="form-row"><label for="sp-outcomes">Expected outcomes (one per line)</label><textarea class="input" id="sp-outcomes" rows="2"></textarea></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="sp-access">Accessibility needs</label><input class="input" id="sp-access" /></div><div class="form-row" style="flex:1;"><label for="sp-perms">Permissions (one per line)</label><textarea class="input" id="sp-perms" rows="2"></textarea></div></div>
    <div class="form-row"><label for="sp-domain">Domain knowledge</label><input class="input" id="sp-domain" /></div>
    <div class="form-row"><label for="sp-data">Allowed test data</label><input class="input" id="sp-data" placeholder="Synthetic data only; no real patient/customer records" /></div>
    <div class="form-actions"><button class="btn" id="sp-cancel">Cancel</button><button class="btn primary" id="sp-save">Create persona</button></div>`);
  $('#sp-cancel').onclick = closeModal;
  $('#sp-save').onclick = async () => {
    const lines = (id) => document.getElementById(id).value.split('\n').map((x) => x.trim()).filter(Boolean);
    try { await post('/api/v1/synthetic/personas', { projectId: state.projectId, name: $('#sp-name').value.trim(), role: $('#sp-role').value.trim(), goals: lines('sp-goals'), expectedWorkflows: lines('sp-workflows'), expectedOutcomes: lines('sp-outcomes'), experienceLevel: $('#sp-exp').value, language: $('#sp-lang').value.trim() || 'en', accessibilityNeeds: $('#sp-access').value.trim() || null, device: $('#sp-device').value.trim() || null, permissions: lines('sp-perms'), domainKnowledge: $('#sp-domain').value.trim() || null, allowedTestData: $('#sp-data').value.trim() || null }); closeModal(); await loadSynthetic(); toast('Synthetic persona created.'); } catch (error) { toast(error.message); }
  };
  $('#sp-name').focus();
}
function openSyntheticRunModal() {
  const personas = state.syntheticPersonas || [];
  if (!personas.length) { toast('Create a synthetic persona first.'); return; }
  openModal(`<h2 id="v3-modal-title">New synthetic journey run</h2><p>Plan a journey in an isolated/synthetic environment. Results must be recorded explicitly as synthetic evidence.</p>
    <div class="form-row"><label for="sr-persona">Persona</label><select class="select" id="sr-persona">${personas.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} · ${esc(p.role)}</option>`).join('')}</select></div>
    <div class="form-row"><label for="sr-title">Journey title</label><input class="input" id="sr-title" placeholder="Clinic onboarding journey" /></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="sr-env">Environment</label><input class="input" id="sr-env" value="synthetic-test" /></div><div class="form-row" style="flex:1;"><label for="sr-url">Application URL (approved test env)</label><input class="input" id="sr-url" placeholder="http://127.0.0.1:…" /></div></div>
    <div class="form-actions"><button class="btn" id="sr-cancel">Cancel</button><button class="btn primary" id="sr-save">Plan journey</button></div>`);
  $('#sr-cancel').onclick = closeModal;
  $('#sr-save').onclick = async () => { try { await post('/api/v1/synthetic/runs', { projectId: state.projectId, personaId: $('#sr-persona').value, title: $('#sr-title').value.trim(), environment: $('#sr-env').value.trim() || 'synthetic', applicationUrl: $('#sr-url').value.trim() || null }); closeModal(); await loadSynthetic(); toast('Journey run planned.'); } catch (error) { toast(error.message); } };
  $('#sr-title').focus();
}
async function openSyntheticJourneyModal(runId) {
  const data = await api(`/api/v1/synthetic/runs/${encodeURIComponent(runId)}/journey${projectQuery()}`);
  const j = data.journey;
  if (!j) {
    openModal(`<h2 id="v3-modal-title">Plan local synthetic journey</h2><p>Declare up to 20 check/evidence steps. The runner evaluates owner-supplied observations locally only — no browser, network, emulator or shell.</p><div class="form-row"><label for="sj-plan">Steps JSON</label><textarea class="input" id="sj-plan" rows="8">[{"key":"landing","title":"Landing visible","kind":"check","expect":{"op":"exists"}},{"key":"proof","title":"Owner evidence","kind":"evidence"}]</textarea></div><div class="form-actions"><button class="btn" id="sj-plan-cancel">Cancel</button><button class="btn primary" id="sj-plan-save">Plan journey</button></div>`);
    $('#sj-plan-cancel').onclick = closeModal;
    $('#sj-plan-save').onclick = async () => { try { const steps = JSON.parse($('#sj-plan').value); await post(`/api/v1/synthetic/runs/${encodeURIComponent(runId)}/journey`, { projectId: state.projectId, steps }); await openSyntheticJourneyModal(runId); } catch (error) { toast(error.message); } };
    return;
  }
  const steps = (j.steps || []).map((s) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title">${esc(s.title)} <span class="badge neutral">${esc(s.kind)}</span> <span class="badge ${s.status === 'passed' ? 'green' : s.status === 'failed' ? 'red' : s.status === 'skipped' ? 'orange' : 'neutral'}">${esc(s.status)}</span></div><div class="criterion-evidence">${esc(s.key)}${s.expectation ? ' · ' + esc(JSON.stringify(s.expectation)) : ''}${s.observed != null ? ' · observed ' + esc(JSON.stringify(s.observed)) : ''}${s.evidence ? ' · ' + esc(s.evidence) : ''}${s.reason ? ' · skipped: ' + esc(s.reason) : ''}</div></div>${s.status === 'pending' && !j.finishedAt ? `<div class="row"><button class="btn small" data-sj-record="${esc(s.key)}">Record…</button><button class="btn small ghost" data-sj-skip="${esc(s.key)}">Skip…</button></div>` : ''}</div>`).join('');
  openWideModal(`<h2 id="v3-modal-title">Local synthetic journey — ${esc(runId)}</h2><p>Steps evaluate owner-supplied observations; labels are synthetic-only. Not a browser/emulator run or human research.</p><div class="row"><span class="badge neutral">runner ${esc(j.runner)}</span><span class="badge ${j.runStatus === 'completed' ? 'green' : 'neutral'}">${esc(j.runStatus)}</span><span class="badge neutral">${esc((j.steps || []).length)} steps</span><span class="badge ${j.taskSuccess ? 'green' : 'orange'}">taskSuccess ${esc(j.taskSuccess)}</span></div><div>${steps}</div><div class="row" style="margin-top:8px;">${!j.finishedAt ? '<button class="btn primary" id="sj-journey-finish">Finish journey…</button>' : ''}<button class="btn" id="sj-journey-close">Close</button></div>`);
  $('#sj-journey-close').onclick = closeModal;
  document.querySelectorAll('[data-sj-record]').forEach((b) => { b.onclick = async () => {
    const raw = prompt('Observed value as JSON (leave blank for evidence-only steps):', ''); if (raw === null) return;
    const evidence = prompt('Owner-supplied evidence/note (optional):', ''); if (evidence === null) return;
    const body = {}; if (raw.trim() !== '') { try { body.observed = JSON.parse(raw); } catch { toast('Observed value must be valid JSON.'); return; } } if (evidence.trim() !== '') body.evidence = evidence.trim();
    try { await post(`/api/v1/synthetic/runs/${encodeURIComponent(runId)}/journey/steps/${encodeURIComponent(b.dataset.sjRecord)}`, body); await openSyntheticJourneyModal(runId); } catch (error) { toast(error.message); }
  }; });
  document.querySelectorAll('[data-sj-skip]').forEach((b) => { b.onclick = async () => { const reason = prompt('Reason for skipping this synthetic step (required):'); if (!reason || !reason.trim()) return; try { await post(`/api/v1/synthetic/runs/${encodeURIComponent(runId)}/journey/steps/${encodeURIComponent(b.dataset.sjSkip)}/skip`, { reason: reason.trim() }); await openSyntheticJourneyModal(runId); } catch (error) { toast(error.message); } }; });
  if ($('#sj-journey-finish')) $('#sj-journey-finish').onclick = async () => { if (!confirm('Finish this synthetic journey with recorded step states? Interaction and duration metrics default to 0; this is not a browser run.')) return; try { await post(`/api/v1/synthetic/runs/${encodeURIComponent(runId)}/journey/finish`, { projectId: state.projectId, interactions: 0, durationMs: 0, recordedBy: 'owner' }); closeModal(); await loadSynthetic(); toast('Synthetic journey finished.'); } catch (error) { toast(error.message); } };
}
function openSyntheticResultModal(runId) {
  openModal(`<h2 id="v3-modal-title">Record synthetic journey result</h2><p>These measurements are synthetic evidence, not genuine human usability research or customer feedback.</p>
    <label class="small muted"><input type="checkbox" id="sj-success" /> Task succeeded</label>
    <div class="row"><div class="form-row" style="flex:1;"><label for="sj-inter">Interactions</label><input class="input" id="sj-inter" type="number" min="0" /></div><div class="form-row" style="flex:1;"><label for="sj-dur">Duration (ms)</label><input class="input" id="sj-dur" type="number" min="0" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="sj-vf">Validation failures</label><input class="input" id="sj-vf" type="number" min="0" value="0" /></div><div class="form-row" style="flex:1;"><label for="sj-nav">Navigation issues</label><input class="input" id="sj-nav" type="number" min="0" value="0" /></div><div class="form-row" style="flex:1;"><label for="sj-mf">Missing feedback</label><input class="input" id="sj-mf" type="number" min="0" value="0" /></div><div class="form-row" style="flex:1;"><label for="sj-us">Unnecessary steps</label><input class="input" id="sj-us" type="number" min="0" value="0" /></div></div>
    <div class="form-row"><label for="sj-access">Accessibility issues</label><input class="input" id="sj-access" /></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="sj-mobile">Mobile usability issues</label><input class="input" id="sj-mobile" /></div><div class="form-row" style="flex:1;"><label for="sj-missing">Missing permissions</label><input class="input" id="sj-missing" /></div></div>
    <div class="form-row"><label for="sj-recovery">Recovery notes</label><input class="input" id="sj-recovery" /></div>
    <div class="form-row"><label for="sj-evidence">Evidence reference / observations (required)</label><textarea class="input" id="sj-evidence" rows="2" placeholder="Synthetic browser trace path, screenshot, observed validation errors"></textarea></div>
    <div class="form-actions"><button class="btn" id="sj-cancel">Cancel</button><button class="btn primary" id="sj-save">Save synthetic result</button></div>`);
  $('#sj-cancel').onclick = closeModal;
  $('#sj-save').onclick = async () => { try { await post(`/api/v1/synthetic/runs/${encodeURIComponent(runId)}/result`, { taskSuccess: $('#sj-success').checked, interactions: Number($('#sj-inter').value || 0), durationMs: Number($('#sj-dur').value || 0), validationFailures: Number($('#sj-vf').value || 0), navigationIssues: Number($('#sj-nav').value || 0), missingFeedback: Number($('#sj-mf').value || 0), unnecessarySteps: Number($('#sj-us').value || 0), accessibilityIssues: $('#sj-access').value.trim() || null, mobileIssues: $('#sj-mobile').value.trim() || null, missingPermissions: $('#sj-missing').value.trim() || null, recoveryNotes: $('#sj-recovery').value.trim() || null, evidence: $('#sj-evidence').value.trim() }); closeModal(); await loadSynthetic(); toast('Synthetic journey result recorded.'); } catch (error) { toast(error.message); } };
  $('#sj-inter').focus();
}

const OUTCOME_TYPES = ['verified_feature','corrected_defect','successful_pull_request','completed_user_journey','verified_requirement'];
const COST_CLASSES = ['actual_billed','existing_subscription','allocated_subscription','incremental_spend','local_estimated','unavailable'];
const CAPTURE_SOURCE_KINDS = ['provider_usage_export','provider_invoice','owner_statement'];
function outcomeMoney(value) { return value === null || value === undefined || value === '' ? '—' : '$' + esc(value); }
function outcomeProvenanceBadge(u) {
  const p = u.provenance || {}; const captured = p.mode === 'captured' || p.captured === true;
  const mode = captured ? 'captured' : 'manual';
  return `<span class="badge ${captured ? 'blue' : 'neutral'}" data-usage-provenance="${esc(mode)}">${mode}</span>`;
}
function outcomeProvenanceDetailsHtml(u) {
  const p = u.provenance || {}; const captured = p.mode === 'captured' || p.captured === true;
  if (!captured) return '';
  const parts = [
    p.sourceKind ? 'source ' + esc(p.sourceKind) : '',
    p.sourceReference ? 'ref ' + esc(p.sourceReference) : '',
    p.lineRef ? 'line ' + esc(p.lineRef) : '',
    p.sourceUrl ? 'url ' + esc(p.sourceUrl) : '',
    p.currency && p.sourceAmount != null ? esc(p.sourceAmount) + ' ' + esc(p.currency) : '',
    p.converted ? '→ USD ' + esc(p.amountUsd) + ' · conversion ' + esc(p.conversionEvidence || 'evidence not recorded') : '',
    p.capturedAt ? 'captured ' + esc(fmtTime(p.capturedAt)) : '',
  ].filter(Boolean);
  return `<div class="muted small" style="margin-top:3px;">Captured provenance · ${parts.join(' · ') || 'details unavailable'}</div>`;
}
function outcomeProvenanceSummaryHtml(a) {
  const p = a.usage?.provenance; if (!p) return '';
  const kinds = Object.entries(p.capturedBySourceKind || {}).map(([kind, count]) => `${esc(kind)} ${esc(count)}`).join(' · ');
  return `<div class="card" style="margin-top:8px;"><div class="row"><strong>Usage provenance</strong><span class="badge neutral">manual ${esc(p.manualRecords ?? 0)}</span><span class="badge blue">captured ${esc(p.capturedRecords ?? 0)}</span></div><div class="muted small" style="margin-top:4px;">Paid cost — manual ${outcomeMoney(p.manualPaidCostUsd)} · captured ${outcomeMoney(p.capturedPaidCostUsd)}${kinds ? ' · captured sources: ' + kinds : ''}</div></div>`;
}
function outcomeAttributionTable(title, rows, includeModel) {
  const list = Array.isArray(rows) ? rows : [];
  const body = list.map((r) => `<tr><td>${esc(r.provider ?? 'unattributed')}${includeModel ? '<div class="muted small">' + esc(r.model ?? 'unattributed') + '</div>' : ''}</td><td>${esc(r.outcomes ?? 0)}</td><td>${esc(r.usageRecords ?? 0)}</td><td>${esc(r.totalTokens ?? 0)}<div class="muted small">${esc(r.tokensInput ?? 0)} in / ${esc(r.tokensOutput ?? 0)} out</div></td><td>${esc(r.recordsWithoutTokenCounts ?? 0)}</td><td>${esc(r.totalRetries ?? 0)} <span class="muted small">avg ${esc(r.averageRetriesPerRecord ?? '—')}</span></td><td>${outcomeMoney(r.paidCostUsd)}</td><td>${outcomeMoney(r.paidCostPerVerifiedOutcome)}</td><td>${esc(r.provenance?.manualRecords ?? 0)} manual / ${esc(r.provenance?.capturedRecords ?? 0)} captured</td></tr>`).join('');
  return `<div style="margin-top:9px;"><div class="section-heading muted small">${esc(title)}</div>${list.length ? `<div style="overflow-x:auto;"><table class="cmp"><thead><tr><th>Provider / model</th><th>Outcomes</th><th>Usage</th><th>Tokens</th><th>No token counts</th><th>Retries</th><th>Paid cost</th><th>Paid / verified outcome</th><th>Provenance</th></tr></thead><tbody>${body}</tbody></table></div>` : '<div class="muted small">No recorded attribution groups.</div>'}</div>`;
}
function outcomeRateHtml(x) {
  if (x.firstPassRate === null || x.firstPassRate === undefined) return '<span class="muted small">— (no first-pass/rework denominator)</span>';
  return `<strong>${esc(x.firstPassRate)}</strong> <span class="muted small">(${esc(x.firstPassRateDenominator ?? ((x.firstPass ?? 0) + (x.rework ?? 0)))} denominator)</span>`;
}
function outcomeMissingSummary(label, m) {
  if (!m) return '<span class="muted small">—</span>';
  const reasons = Object.entries(m).filter(([k, v]) => k !== 'total' && typeof v === 'number' && v > 0).map(([k, v]) => `${k} ${v}`).join(', ');
  return `${esc(m.total ?? 0)}${reasons ? ` <span class="muted small">(${esc(reasons)})</span>` : ''}`;
}
function outcomeWorkflowHtml(w) {
  if (!w) return '';
  const o = w.outcomes || {}; const wi = w.workItems || {};
  const cohorts = Object.entries(w.cohorts || {});
  const items = Array.isArray(w.items) ? w.items : [];
  const cohortRows = cohorts.map(([name, c]) => `<tr><td><code>${esc(name)}</code></td><td>${esc(c.outcomes ?? 0)}</td><td>${esc(c.workItems ?? 0)}</td><td>${esc(c.usageRecords ?? 0)}</td><td>${esc(c.totalTokens ?? 0)}</td><td>${outcomeMoney(c.paidCostUsd)}</td><td>${outcomeMoney(c.paidCostPerVerifiedOutcome)}</td><td>${esc(c.paidUsageRecords ?? 0)}</td></tr>`).join('');
  const itemRows = items.map((i) => `<tr><td><code>${esc(i.workItemId || '—')}</code></td><td>${esc(i.title || '—')}</td><td>${esc(i.kind || '—')} · ${esc(i.stage || '—')}</td><td><span class="badge ${i.classification === 'first_pass' ? 'green' : i.classification === 'rework' ? 'orange' : 'neutral'}">${esc(i.classification || '—')}</span></td><td>${esc(i.outcomes ?? 0)}</td><td>${esc(i.usageRecords ?? 0)}</td><td>${esc(i.totalTokens ?? 0)}</td><td>${outcomeMoney(i.paidCostUsd)}</td><td>${outcomeMoney(i.paidCostPerVerifiedOutcome)}</td><td>${esc(i.reworkEvents ?? 0)}</td></tr>`).join('');
  return `<div class="card" style="margin-top:9px;"><strong>Workflow first-pass / rework join</strong>
    <div class="setting-grid" style="margin-top:8px;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));">
      <div class="card"><div class="muted small">Outcomes</div><strong>${esc(o.total ?? 0)} total</strong><div class="muted small">linked ${esc(o.linked ?? 0)} · unlinked ${esc(o.unlinked ?? 0)}</div></div>
      <div class="card"><div class="muted small">Outcome first-pass / rework</div><strong>${esc(o.firstPass ?? 0)} first pass · ${esc(o.rework ?? 0)} rework</strong><div class="muted small">awaiting evidence ${esc(o.awaitingCompletionEvidence ?? 0)}</div><div class="small">first-pass rate: ${outcomeRateHtml(o)}</div></div>
      <div class="card"><div class="muted small">Work items (distinct linked)</div><strong>${esc(wi.total ?? 0)} total</strong><div class="muted small">first pass ${esc(wi.firstPass ?? 0)} · rework ${esc(wi.rework ?? 0)} · awaiting ${esc(wi.awaitingCompletionEvidence ?? 0)}</div><div class="small">first-pass rate: ${outcomeRateHtml(wi)}</div></div>
      <div class="card"><div class="muted small">Missing joins (unlinked, excluded from rates)</div><div class="small">Outcome rows: ${outcomeMissingSummary('outcomes', w.missing?.outcomes)}</div><div class="small">Usage rows: ${outcomeMissingSummary('usage', w.missing?.usage)}</div></div>
    </div>
    ${cohortRows ? `<div style="overflow-x:auto;margin-top:9px;"><table class="cmp"><thead><tr><th>Cohort</th><th>Outcomes</th><th>Work items</th><th>Usage</th><th>Tokens</th><th>Paid cost</th><th>Paid / verified outcome</th><th>Paid usage records</th></tr></thead><tbody>${cohortRows}</tbody></table></div>` : ''}
    ${items.length ? `<details style="margin-top:8px;"><summary class="small muted">Linked work items (${items.length})</summary><div style="overflow-x:auto;"><table class="cmp"><thead><tr><th>Work item</th><th>Title</th><th>Kind · stage</th><th>Classification</th><th>Outcomes</th><th>Usage</th><th>Tokens</th><th>Paid cost</th><th>Paid / verified outcome</th><th>Rework events</th></tr></thead><tbody>${itemRows}</tbody></table></div></details>` : '<div class="muted small" style="margin-top:7px;">No linked work items in this window.</div>'}
    <div class="muted small" style="margin-top:7px;">${esc(w.basis || 'First-pass/rework is inferred from recorded stage transitions; it is not an explicit per-outcome pass flag.')}</div>
  </div>`;
}
function outcomeJoinsHtml(a) {
  const joins = a.joins; if (!joins) return '';
  const attribution = joins.attribution || {};
  return `<div class="card" style="margin-top:9px;"><strong>Attribution efficiency joins</strong><div class="muted small" style="margin-top:3px;">Group-level joins by exact recorded provider/model strings — not causal or one-to-one outcome/usage matching. Null per-outcome cost stays “—”; subscription and local estimates are never counted as paid.</div>${outcomeAttributionTable('By model', attribution.byModel, true)}${outcomeAttributionTable('By provider', attribution.byProvider, false)}${Array.isArray(joins.limitations) && joins.limitations.length ? `<details style="margin-top:8px;"><summary class="small muted">Join limitations (${joins.limitations.length})</summary><ul class="small" style="margin:5px 0 0;padding-left:18px;">${joins.limitations.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}</div>${outcomeWorkflowHtml(joins.workflow)}`;
}
async function loadOutcomes() {
  if (!state.projectId) { $('#v3-view').innerHTML = '<div class="view-inner"><div class="empty"><h3>Select a project</h3><p>Outcome economics is computed per explicit project.</p></div></div>'; return; }
  const q = projectQuery();
  const [a, oData, uData] = await Promise.all([api('/api/v1/outcome-economics/analytics' + q), api('/api/v1/outcome-economics/outcomes' + q), api('/api/v1/outcome-economics/usage' + q)]);
  const costRows = Object.entries(a.usage.byCostClass).map(([cls, v]) => `<div class="row" style="margin-top:4px;"><span class="badge ${['actual_billed','incremental_spend'].includes(cls) ? 'green' : cls === 'unavailable' ? 'neutral' : 'blue'}">${esc(cls)}</span><span class="growth muted small">${v.count} record(s) · ${v.amountUsd == null ? 'amount unavailable' : '$' + v.amountUsd}</span></div>`).join('');
  const outcomeCards = (oData.outcomes || []).slice(0, 30).map((o) => `<div class="card" style="margin-bottom:6px;"><div class="row"><span class="badge green">${esc(o.outcomeType)}</span><strong style="flex:1;">${esc(o.agent || 'unattributed')}</strong><span class="muted small">${esc(fmtTime(o.occurredAt))}</span></div><div class="muted small">verified by ${esc(o.verifiedBy)} · evidence: ${esc(o.evidence)}</div></div>`).join('') || '<div class="muted small">No verified outcomes recorded.</div>';
  const usageCards = (uData.usage || []).slice(0, 30).map((u) => `<div class="card" style="margin-bottom:6px;"><div class="row"><span class="badge neutral">${esc(u.costClass)}</span>${outcomeProvenanceBadge(u)}<strong style="flex:1;">${esc(u.agent || 'unattributed')}${u.model ? ' · ' + esc(u.model) : ''}</strong><span class="muted small">${u.amountUsd == null ? 'unavailable' : '$' + esc(u.amountUsd)}</span></div><div class="muted small">tokens ${esc(u.tokensInput ?? '—')} in / ${esc(u.tokensOutput ?? '—')} out · duration ${esc(u.durationMs ?? '—')} ms · retries ${esc(u.retryCount)}${u.allocationMethod ? ' · method: ' + esc(u.allocationMethod) : ''} · evidence: ${esc(u.evidence)}</div>${outcomeProvenanceDetailsHtml(u)}</div>`).join('') || '<div class="muted small">No usage records yet.</div>';
  const provenanceSummary = outcomeProvenanceSummaryHtml(a);
  const joinsHtml = outcomeJoinsHtml(a);
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Outcome Economics</h2><p>Only verified outcomes count. Actual billed and incremental spend are divided by verified outcomes; subscription/local estimates remain separate. No fabricated costs.</p></div><div class="row"><button class="btn" data-outcome-capture-new>＋ Capture source</button><button class="btn" data-outcome-usage-new>＋ Record usage</button><button class="btn primary" data-outcome-new>＋ Record verified outcome</button></div></div>
    <div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));"><div class="card"><div class="muted small">Verified outcomes</div><strong style="font-size:22px;">${a.outcomes.totalVerified}</strong></div><div class="card"><div class="muted small">Paid cost / verified outcome</div><strong style="font-size:22px;">${a.paidCostPerVerifiedOutcome == null ? '—' : '$' + a.paidCostPerVerifiedOutcome}</strong></div><div class="card"><div class="muted small">Usage records</div><strong style="font-size:22px;">${a.usage.records}</strong></div><div class="card"><div class="muted small">Total retries</div><strong style="font-size:22px;">${a.usage.totalRetries}</strong></div></div>
    <div class="card" style="margin-top:9px;"><strong>Cost basis:</strong> ${esc(a.paidCostBasis)}</div>
    <div class="card" style="margin-top:8px;"><strong>Cost classes</strong>${costRows}<div class="muted small" style="margin-top:6px;">Tokens: ${esc(a.usage.tokensInput)} in · ${esc(a.usage.tokensOutput)} out · records without token counts: ${esc(a.usage.recordsWithoutTokenCounts)}</div><div class="muted small">${esc(a.dataLimitations.note)}</div></div>
    ${provenanceSummary}${joinsHtml}
    <div class="setting-grid" style="margin-top:10px;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));"><div><div class="section-heading muted small">Verified outcome events</div>${outcomeCards}</div><div><div class="section-heading muted small">Resource usage facts</div>${usageCards}</div></div></div>`;
}
function openOutcomeModal() {
  openModal(`<h2 id="v3-modal-title">Record verified outcome</h2><p>Only record outcomes that have verification evidence. These events are the denominator for paid cost per verified outcome.</p>
    <div class="form-row"><label for="oe-type">Outcome type</label><select class="select" id="oe-type">${OUTCOME_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('')}</select></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="oe-agent">Agent</label><input class="input" id="oe-agent" placeholder="agent-a" /></div><div class="form-row" style="flex:1;"><label for="oe-provider">Provider</label><input class="input" id="oe-provider" placeholder="local / subscription" /></div><div class="form-row" style="flex:1;"><label for="oe-model">Model</label><input class="input" id="oe-model" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="oe-role">Role</label><input class="input" id="oe-role" /></div><div class="form-row" style="flex:1;"><label for="oe-task">Task type</label><input class="input" id="oe-task" /></div></div>
    <div class="form-row"><label for="oe-evidence">Evidence (required)</label><textarea class="input" id="oe-evidence" rows="2" placeholder="Verified test/browser evidence reference"></textarea></div>
    <div class="form-row"><label for="oe-verifier">Verified by (required)</label><input class="input" id="oe-verifier" placeholder="independent-reviewer" /></div>
    <div class="form-actions"><button class="btn" id="oe-cancel">Cancel</button><button class="btn primary" id="oe-save">Save verified outcome</button></div>`);
  $('#oe-cancel').onclick = closeModal;
  $('#oe-save').onclick = async () => { try { await post('/api/v1/outcome-economics/outcomes', { projectId: state.projectId, outcomeType: $('#oe-type').value, agent: $('#oe-agent').value.trim() || null, provider: $('#oe-provider').value.trim() || null, model: $('#oe-model').value.trim() || null, role: $('#oe-role').value.trim() || null, taskType: $('#oe-task').value.trim() || null, evidence: $('#oe-evidence').value.trim(), verifiedBy: $('#oe-verifier').value.trim() }); closeModal(); await loadOutcomes(); toast('Verified outcome recorded.'); } catch (error) { toast(error.message); } };
  $('#oe-agent').focus();
}
function openUsageModal() {
  openModal(`<h2 id="v3-modal-title">Record resource usage</h2><p>Cost class matters: actual billed/incremental spend are real paid cost; subscription and local estimates stay separate; unavailable is never fabricated.</p>
    <div class="form-row"><label for="ru-class">Cost class</label><select class="select" id="ru-class">${COST_CLASSES.map((c) => `<option value="${c}">${c}</option>`).join('')}</select></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="ru-amount">Amount USD (blank for unavailable)</label><input class="input" id="ru-amount" type="number" step="any" min="0" /></div><div class="form-row" style="flex:1;"><label for="ru-method">Allocation method (required for allocated_subscription)</label><input class="input" id="ru-method" placeholder="documented method" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="ru-agent">Agent</label><input class="input" id="ru-agent" /></div><div class="form-row" style="flex:1;"><label for="ru-model">Model</label><input class="input" id="ru-model" /></div><div class="form-row" style="flex:1;"><label for="ru-provider">Provider</label><input class="input" id="ru-provider" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="ru-in">Tokens input</label><input class="input" id="ru-in" type="number" min="0" /></div><div class="form-row" style="flex:1;"><label for="ru-out">Tokens output</label><input class="input" id="ru-out" type="number" min="0" /></div><div class="form-row" style="flex:1;"><label for="ru-dur">Duration ms</label><input class="input" id="ru-dur" type="number" min="0" /></div><div class="form-row" style="flex:1;"><label for="ru-retry">Retries</label><input class="input" id="ru-retry" type="number" min="0" value="0" /></div></div>
    <div class="form-row"><label for="ru-evidence">Evidence (required)</label><textarea class="input" id="ru-evidence" rows="2" placeholder="Invoice/usage record or measurement source"></textarea></div>
    <div class="form-actions"><button class="btn" id="ru-cancel">Cancel</button><button class="btn primary" id="ru-save">Save usage record</button></div>`);
  $('#ru-cancel').onclick = closeModal;
  $('#ru-save').onclick = async () => {
    const amountRaw = $('#ru-amount').value.trim();
    const body = { projectId: state.projectId, costClass: $('#ru-class').value, amountUsd: amountRaw === '' ? undefined : Number(amountRaw), allocationMethod: $('#ru-method').value.trim() || null, agent: $('#ru-agent').value.trim() || null, provider: $('#ru-provider').value.trim() || null, model: $('#ru-model').value.trim() || null, tokensInput: $('#ru-in').value === '' ? null : Number($('#ru-in').value), tokensOutput: $('#ru-out').value === '' ? null : Number($('#ru-out').value), durationMs: $('#ru-dur').value === '' ? null : Number($('#ru-dur').value), retryCount: Number($('#ru-retry').value || 0), evidence: $('#ru-evidence').value.trim() };
    try { await post('/api/v1/outcome-economics/usage', body); closeModal(); await loadOutcomes(); toast('Usage record saved.'); } catch (error) { toast(error.message); }
  };
  $('#ru-amount').focus();
}

function outcomeCaptureText(id) { return $(`#${id}`)?.value.trim() || ''; }
function outcomeCaptureNumber(id, { integer = false } = {}) {
  const raw = outcomeCaptureText(id); if (raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || (integer && !Number.isInteger(value))) throw new Error(`Field ${id} must be a valid ${integer ? 'integer' : 'number'}.`);
  return value;
}
function openOutcomeCaptureModal() {
  if (!state.projectId) { toast('Select an explicit project first.'); return; }
  openWideModal(`<h2 id="v3-modal-title">Capture usage source</h2>
    <p>Capture owner-supplied provider usage, invoice or statement facts as one all-or-nothing batch. No provider data is fetched, no exchange rate is invented and unavailable amounts stay unavailable.</p>
    <div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
      <div class="form-row"><label for="outcome-capture-source-kind">Source kind</label><select class="select" id="outcome-capture-source-kind">${CAPTURE_SOURCE_KINDS.map((k) => `<option value="${k}">${k}</option>`).join('')}</select></div>
      <div class="form-row"><label for="outcome-capture-source-ref">Source reference (required)</label><input class="input" id="outcome-capture-source-ref" placeholder="INV-2026-12" /></div>
      <div class="form-row"><label for="outcome-capture-source-url">Source URL (optional http/s)</label><input class="input" id="outcome-capture-source-url" placeholder="https://…" /></div>
      <div class="form-row"><label for="outcome-capture-currency">Currency (for monetary rows)</label><input class="input" id="outcome-capture-currency" value="USD" placeholder="USD" /></div>
      <div class="form-row"><label for="outcome-capture-captured-at">Captured at (optional ISO)</label><input class="input" id="outcome-capture-captured-at" placeholder="2026-12-20T12:00:00Z" /></div>
    </div>
    <div class="form-row"><label for="outcome-capture-evidence">Source evidence (required)</label><textarea class="input" id="outcome-capture-evidence" rows="2" placeholder="Invoice PDF + usage export line items; owner statement reference"></textarea></div>
    <div class="card" style="margin-top:8px;"><strong>Captured usage row</strong><div class="muted small" style="margin-top:2px;">Add one structured row now. Use Additional rows below for a JSON array. Amounts on unavailable rows are omitted; non-USD rows need an explicit USD conversion and evidence.</div>
      <div class="setting-grid" style="margin-top:8px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
        <div class="form-row"><label for="outcome-capture-line-ref">Line ref (required, unique)</label><input class="input" id="outcome-capture-line-ref" value="L1" /></div>
        <div class="form-row"><label for="outcome-capture-prompt-id">Prompt id (optional)</label><input class="input" id="outcome-capture-prompt-id" /></div>
        <div class="form-row"><label for="outcome-capture-row-cost-class">Cost class</label><select class="select" id="outcome-capture-row-cost-class">${COST_CLASSES.map((c) => `<option value="${c}">${c}</option>`).join('')}</select></div>
        <div class="form-row"><label for="outcome-capture-amount">Amount (source currency)</label><input class="input" id="outcome-capture-amount" type="number" step="any" min="0" /></div>
        <div class="form-row"><label for="outcome-capture-amount-usd">Explicit USD amount</label><input class="input" id="outcome-capture-amount-usd" type="number" step="any" min="0" /></div>
        <div class="form-row"><label for="outcome-capture-conversion-evidence">Conversion evidence (non-USD)</label><input class="input" id="outcome-capture-conversion-evidence" placeholder="Bank rate / invoice conversion note" /></div>
        <div class="form-row"><label for="outcome-capture-allocation-method">Allocation method (allocated subscription)</label><input class="input" id="outcome-capture-allocation-method" /></div>
        <div class="form-row"><label for="outcome-capture-agent">Agent</label><input class="input" id="outcome-capture-agent" /></div>
        <div class="form-row"><label for="outcome-capture-provider">Provider</label><input class="input" id="outcome-capture-provider" /></div>
        <div class="form-row"><label for="outcome-capture-model">Model</label><input class="input" id="outcome-capture-model" /></div>
        <div class="form-row"><label for="outcome-capture-role">Role</label><input class="input" id="outcome-capture-role" /></div>
        <div class="form-row"><label for="outcome-capture-task-type">Task type</label><input class="input" id="outcome-capture-task-type" /></div>
        <div class="form-row"><label for="outcome-capture-tokens-in">Tokens input</label><input class="input" id="outcome-capture-tokens-in" type="number" min="0" step="1" /></div>
        <div class="form-row"><label for="outcome-capture-tokens-out">Tokens output</label><input class="input" id="outcome-capture-tokens-out" type="number" min="0" step="1" /></div>
        <div class="form-row"><label for="outcome-capture-duration-ms">Duration ms</label><input class="input" id="outcome-capture-duration-ms" type="number" min="0" step="1" /></div>
        <div class="form-row"><label for="outcome-capture-retry-count">Retries (defaults 0)</label><input class="input" id="outcome-capture-retry-count" type="number" min="0" step="1" /></div>
        <div class="form-row"><label for="outcome-capture-row-evidence">Row evidence (optional override)</label><input class="input" id="outcome-capture-row-evidence" /></div>
        <div class="form-row"><label for="outcome-capture-recorded-at">Row recorded at (optional ISO)</label><input class="input" id="outcome-capture-recorded-at" placeholder="2026-12-20T12:00:00Z" /></div>
      </div>
    </div>
    <details style="margin-top:8px;"><summary class="small muted">Additional rows as JSON array (optional)</summary><div class="form-row"><label for="outcome-capture-extra-rows">Rows JSON</label><textarea class="input" id="outcome-capture-extra-rows" rows="3" placeholder='[{"lineRef":"L2","costClass":"actual_billed","amount":1.5}]'></textarea></div><div class="muted small">Rows use the same whitelisted fields as the service capture input; JSON is parsed locally and submitted with this batch. No values are fetched or invented.</div></details>
    <div id="outcome-capture-result" role="region" aria-live="polite"></div>
    <div class="form-actions"><button class="btn" id="outcome-capture-close">Close</button><button class="btn primary" id="outcome-capture-save">Capture batch</button></div>`);
  $('#outcome-capture-close').onclick = closeModal;
  $('#outcome-capture-save').onclick = async () => {
    const resultEl = $('#outcome-capture-result');
    let result;
    try {
      const sourceReference = outcomeCaptureText('outcome-capture-source-ref'); if (!sourceReference) throw new Error('Source reference is required.');
      const evidence = outcomeCaptureText('outcome-capture-evidence'); if (!evidence) throw new Error('Source evidence is required.');
      const lineRef = outcomeCaptureText('outcome-capture-line-ref'); if (!lineRef) throw new Error('Line reference is required.');
      const costClass = outcomeCaptureText('outcome-capture-row-cost-class') || 'actual_billed';
      const row = { lineRef, costClass };
      if (costClass !== 'unavailable') {
        const amount = outcomeCaptureNumber('outcome-capture-amount'); if (amount !== undefined) row.amount = amount;
        const amountUsd = outcomeCaptureNumber('outcome-capture-amount-usd'); if (amountUsd !== undefined) row.amountUsd = amountUsd;
      }
      for (const [key, id] of [['promptId', 'outcome-capture-prompt-id'], ['agent', 'outcome-capture-agent'], ['provider', 'outcome-capture-provider'], ['model', 'outcome-capture-model'], ['role', 'outcome-capture-role'], ['taskType', 'outcome-capture-task-type'], ['conversionEvidence', 'outcome-capture-conversion-evidence'], ['allocationMethod', 'outcome-capture-allocation-method'], ['evidence', 'outcome-capture-row-evidence'], ['recordedAt', 'outcome-capture-recorded-at']]) {
        const value = outcomeCaptureText(id); if (value) row[key] = value;
      }
      for (const [key, id] of [['tokensInput', 'outcome-capture-tokens-in'], ['tokensOutput', 'outcome-capture-tokens-out'], ['durationMs', 'outcome-capture-duration-ms'], ['retryCount', 'outcome-capture-retry-count']]) {
        const value = outcomeCaptureNumber(id, { integer: true }); if (value !== undefined) row[key] = value;
      }
      let rows = [row];
      const extraRaw = outcomeCaptureText('outcome-capture-extra-rows');
      if (extraRaw) {
        let extra; try { extra = JSON.parse(extraRaw); } catch { throw new Error('Additional rows must be valid JSON.'); }
        if (!Array.isArray(extra)) throw new Error('Additional rows must be a JSON array.');
        rows = rows.concat(extra);
      }
      const body = { projectId: state.projectId, sourceKind: outcomeCaptureText('outcome-capture-source-kind'), sourceReference, evidence, rows };
      const sourceUrl = outcomeCaptureText('outcome-capture-source-url'); if (sourceUrl) body.sourceUrl = sourceUrl;
      const currency = outcomeCaptureText('outcome-capture-currency'); if (currency) body.currency = currency;
      const capturedAt = outcomeCaptureText('outcome-capture-captured-at'); if (capturedAt) body.capturedAt = capturedAt;
      result = await post('/api/v1/outcome-economics/usage/capture', body);
    } catch (error) {
      if (resultEl) resultEl.innerHTML = `<div class="card" style="margin-top:10px;"><span class="badge red">Capture blocked</span> <span class="small">${esc(error.message)}</span></div>`;
      toast(error.message); return;
    }
    if (resultEl) resultEl.innerHTML = `<div class="card" style="margin-top:10px;"><div class="row"><span class="badge green">captured</span><strong>Source batch accepted</strong></div><div class="small" style="margin-top:4px;">Inserted ${esc(result.insertedCount ?? 0)} · already existing ${esc(result.existingCount ?? 0)} · source ${esc(result.sourceKind || '—')} · reference ${esc(result.sourceReference || '—')}</div></div>`;
    toast(`Usage source captured: ${result.insertedCount ?? 0} inserted, ${result.existingCount ?? 0} existing.`);
    loadOutcomes().catch((error) => toast(error.message));
  };
}

const PI_SOURCE_TYPES = ['competitor','review','app_store','pricing_page','publication','regulatory','owner_feedback','other'];
const PI_CATEGORIES = ['feature','pricing','complaint','market_trend','technology','regulatory','customer_feedback'];
async function loadMarket() {
  if (!state.projectId) { $('#v3-view').innerHTML = '<div class="view-inner"><div class="empty"><h3>Select a project</h3><p>Product Intelligence is project-scoped.</p></div></div>'; return; }
  const q = projectQuery();
  const filters = state.marketIntelFilters || {};
  const historyQ = new URLSearchParams({ projectId: state.projectId });
  for (const k of ['trackKey', 'competitor', 'from', 'to']) if (filters[k]) historyQ.set(k, filters[k]);
  const backlogQ = new URLSearchParams({ projectId: state.projectId });
  if (filters.trackKey) backlogQ.set('trackKey', filters.trackKey);
  const [sData, oData, oppData, summary, snapshotsData, priceHistoryData, changeSummaryData, backlogLinkageData] = await Promise.all([
    api('/api/v1/product-intelligence/sources' + q),
    api('/api/v1/product-intelligence/observations' + q),
    api('/api/v1/product-intelligence/opportunities' + q),
    api('/api/v1/product-intelligence/summary' + q),
    api('/api/v1/product-intelligence/snapshots?' + new URLSearchParams({ projectId: state.projectId }).toString()).catch((error) => ({ __error: error.message || 'unavailable' })),
    api('/api/v1/product-intelligence/price-history?' + historyQ.toString()).catch((error) => ({ __error: error.message || 'unavailable' })),
    api('/api/v1/product-intelligence/change-summary?' + historyQ.toString()).catch((error) => ({ __error: error.message || 'unavailable' })),
    api('/api/v1/product-intelligence/backlog-linkage?' + backlogQ.toString()).catch((error) => ({ __error: error.message || 'unavailable' })),
  ]);
  const sources = sData.sources || []; const observations = oData.observations || []; const opportunities = oppData.opportunities || [];
  state.marketSources = sources; state.marketObservations = observations;
  state.marketSnapshots = Array.isArray(snapshotsData?.snapshots) ? snapshotsData.snapshots : [];
  state.marketPriceHistory = priceHistoryData; state.marketChangeSummary = changeSummaryData; state.marketBacklogLinkage = backlogLinkageData;
  const sourceCards = sources.map((s) => `<div class="card" style="margin-bottom:7px;"><div class="row"><span class="badge neutral">${esc(s.sourceType)}</span><strong style="flex:1;">${esc(s.title || s.url)}</strong><span class="muted small">${esc(s.reliability)}</span></div><div class="muted small" style="margin-top:4px;"><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.url)}</a></div><div class="muted small">${esc(s.publisher || 'publisher unknown')} · retrieved ${esc(fmtTime(s.retrievedAt))}${s.publishedAt ? ' · published ' + esc(fmtTime(s.publishedAt)) : ''}${s.market ? ' · ' + esc(s.market) : ''}${s.currency ? ' · ' + esc(s.currency) : ''}</div></div>`).join('') || '<div class="muted small">No sources yet.</div>';
  const obsCards = observations.map((o) => `<div class="card" style="margin-bottom:7px;"><div class="row"><span class="badge neutral">${esc(o.category)}</span><strong style="flex:1;">${esc(o.competitor || 'unattributed')}</strong><span class="badge ${o.verificationStatus === 'reviewed' ? 'green' : o.verificationStatus === 'outdated' ? 'orange' : 'neutral'}">${esc(o.verificationStatus)}</span></div>
    <div class="row" style="margin-top:4px;">${o.snapshotId ? `<span class="badge blue">snapshot</span><span class="muted small"><code>${esc(o.snapshotId)}</code> · track <code>${esc(o.trackKey || '—')}</code> · observed ${esc(o.observedAt ? fmtTime(o.observedAt) : '—')}</span>` : '<span class="badge neutral">manual</span><span class="muted small">plain observation — not part of a recorded snapshot</span>'}</div>
    <div class="muted small" style="margin-top:4px;">${esc(o.statement)}</div>${o.evidenceExcerpt ? `<div class="muted small">Evidence excerpt: ${esc(o.evidenceExcerpt)}</div>` : ''}<div class="muted small">confidence ${esc(o.confidence)}${o.priceAmount != null ? ' · price ' + esc(o.priceAmount) + ' ' + esc(o.priceCurrency || '') + (o.pricePeriod ? ' / ' + esc(o.pricePeriod) : '') : ''}${o.reviewedBy ? ' · reviewed by ' + esc(o.reviewedBy) : ''}</div>${o.verificationStatus === 'unverified' ? `<div class="row" style="margin-top:5px;"><button class="btn small" data-market-review="${esc(o.id)}">Mark reviewed</button></div>` : ''}</div>`).join('') || '<div class="muted small">No observations yet.</div>';
  const oppCards = opportunities.map((o) => `<div class="card" style="margin-bottom:7px;"><div class="row"><span class="status st-${o.status === 'accepted' ? 'done' : o.status === 'rejected' ? 'blocked' : 'pending'}">${esc(o.status)}</span><strong style="flex:1;">${esc(o.title)}</strong></div><div class="muted small" style="margin-top:4px;">${esc(o.rationale)}</div>${o.proposedExperiment ? `<div class="muted small">Proposed experiment: ${esc(o.proposedExperiment)}</div>` : ''}${o.ownerDecision ? `<div class="muted small"><strong>Owner decision:</strong> ${esc(o.ownerDecision)} · ${esc(o.decidedBy || '')}</div>` : ''}${['proposed','reviewing'].includes(o.status) ? `<div class="row" style="margin-top:5px;"><button class="btn small" data-market-decision="accepted" data-market-opp="${esc(o.id)}">Accept</button><button class="btn small ghost" data-market-decision="rejected" data-market-opp="${esc(o.id)}">Reject</button></div>` : ''}</div>`).join('') || '<div class="muted small">No opportunity proposals yet.</div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Product Intelligence</h2><p>Source-tracked market observations and a reviewable opportunity backlog. Missing evidence is never treated as proof of absence; no automatic mandatory work.</p></div><div class="row"><button class="btn" data-market-source-new>＋ Source</button><button class="btn" data-market-observation-new>＋ Observation</button><button class="btn" data-market-snapshot-new>＋ Snapshot</button><button class="btn primary" data-market-opportunity-new>＋ Opportunity</button></div></div>
    <div class="filters"><span class="chip active">Sources <span class="n">${summary.sources}</span></span><span class="chip">Observations <span class="n">${summary.observations}</span></span><span class="chip">Opportunities <span class="n">${summary.opportunities}</span></span><span class="chip">Accepted <span class="n">${summary.byOpportunityStatus?.accepted ?? 0}</span></span></div>
    <div class="muted small" style="margin:5px 0 9px;">${esc(summary.note)}</div>
    ${marketIntelFiltersHtml()}
    ${marketSnapshotsPanelHtml(snapshotsData)}
    ${marketPriceHistoryPanelHtml(priceHistoryData)}
    ${marketChangeSummaryHtml(changeSummaryData)}
    ${marketBacklogLinkageHtml(backlogLinkageData)}
    <div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));"><div><div class="section-heading muted small">Sources</div>${sourceCards}</div><div><div class="section-heading muted small">Observations</div>${obsCards}</div><div><div class="section-heading muted small">Opportunity backlog</div>${oppCards}</div></div></div>`;
  syncMarketDiffSelectors();
  const diffSource = $('#market-diff-source'); if (diffSource) diffSource.onchange = syncMarketDiffSelectors;
}
function openMarketSourceModal() {
  openModal(`<h2 id="v3-modal-title">Record market source</h2><p>Record the exact URL, retrieval/publication dates, market, currency and reliability. Respect website access conditions; do not copy protected assets.</p>
    <div class="form-row"><label for="mis-url">Source URL</label><input class="input" id="mis-url" placeholder="https://…" /></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mis-title">Title</label><input class="input" id="mis-title" /></div><div class="form-row" style="flex:1;"><label for="mis-publisher">Publisher</label><input class="input" id="mis-publisher" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mis-type">Source type</label><select class="select" id="mis-type">${PI_SOURCE_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('')}</select></div><div class="form-row" style="flex:1;"><label for="mis-reliability">Reliability</label><select class="select" id="mis-reliability"><option value="unknown">unknown</option><option value="low">low</option><option value="medium">medium</option><option value="high">high</option></select></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mis-published">Published at (optional ISO)</label><input class="input" id="mis-published" placeholder="2026-12-19T10:00:00Z" /></div><div class="form-row" style="flex:1;"><label for="mis-market">Market</label><input class="input" id="mis-market" placeholder="Egypt" /></div><div class="form-row" style="flex:1;"><label for="mis-currency">Currency</label><input class="input" id="mis-currency" placeholder="USD" /></div></div>
    <div class="form-row"><label for="mis-notes">Access notes</label><input class="input" id="mis-notes" /></div>
    <div class="form-actions"><button class="btn" id="mis-cancel">Cancel</button><button class="btn primary" id="mis-save">Save source</button></div>`);
  $('#mis-cancel').onclick = closeModal;
  $('#mis-save').onclick = async () => { try { await post('/api/v1/product-intelligence/sources', { projectId: state.projectId, url: $('#mis-url').value.trim(), title: $('#mis-title').value.trim() || null, publisher: $('#mis-publisher').value.trim() || null, sourceType: $('#mis-type').value, reliability: $('#mis-reliability').value, publishedAt: $('#mis-published').value.trim() || null, market: $('#mis-market').value.trim() || null, currency: $('#mis-currency').value.trim() || null, accessNotes: $('#mis-notes').value.trim() || null }); closeModal(); await loadMarket(); toast('Market source recorded.'); } catch (error) { toast(error.message); } };
  $('#mis-url').focus();
}
function openMarketObservationModal() {
  const sources = state.marketSources || []; if (!sources.length) { toast('Record a source first.'); return; }
  openModal(`<h2 id="v3-modal-title">Record observation</h2><p>State only what the source supports. Do not infer missing competitor capabilities from missing evidence.</p>
    <div class="form-row"><label for="mio-source">Source</label><select class="select" id="mio-source">${sources.map((s) => `<option value="${esc(s.id)}">${esc(s.title || s.url)} · ${esc(s.publisher || '')}</option>`).join('')}</select></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mio-competitor">Competitor / product</label><input class="input" id="mio-competitor" /></div><div class="form-row" style="flex:1;"><label for="mio-category">Category</label><select class="select" id="mio-category">${PI_CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join('')}</select></div></div>
    <div class="form-row"><label for="mio-statement">Observation (factual, source-bound)</label><textarea class="input" id="mio-statement" rows="2"></textarea></div>
    <div class="form-row"><label for="mio-excerpt">Evidence excerpt / notes</label><textarea class="input" id="mio-excerpt" rows="2"></textarea></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="mio-price">Observed price amount (optional)</label><input class="input" id="mio-price" type="number" step="any" min="0" /></div><div class="form-row" style="flex:1;"><label for="mio-currency">Price currency</label><input class="input" id="mio-currency" placeholder="USD" /></div><div class="form-row" style="flex:1;"><label for="mio-period">Period</label><input class="input" id="mio-period" placeholder="month" /></div></div>
    <div class="form-row"><label for="mio-confidence">Confidence (0–1)</label><input class="input" id="mio-confidence" type="number" min="0" max="1" step="0.05" value="0.5" /></div>
    <div class="form-actions"><button class="btn" id="mio-cancel">Cancel</button><button class="btn primary" id="mio-save">Save observation</button></div>`);
  $('#mio-cancel').onclick = closeModal;
  $('#mio-save').onclick = async () => { const price = $('#mio-price').value.trim(); try { await post('/api/v1/product-intelligence/observations', { projectId: state.projectId, sourceId: $('#mio-source').value, competitor: $('#mio-competitor').value.trim() || null, category: $('#mio-category').value, statement: $('#mio-statement').value.trim(), evidenceExcerpt: $('#mio-excerpt').value.trim() || null, priceAmount: price === '' ? null : Number(price), priceCurrency: $('#mio-currency').value.trim() || null, pricePeriod: $('#mio-period').value.trim() || null, confidence: Number($('#mio-confidence').value) }); closeModal(); await loadMarket(); toast('Observation recorded (unverified until reviewed).'); } catch (error) { toast(error.message); } };
  $('#mio-statement').focus();
}
function openMarketOpportunityModal() {
  const observations = state.marketObservations || [];
  openModal(`<h2 id="v3-modal-title">Propose opportunity</h2><p>Opportunities are reviewable suggestions, not mandatory work. The owner decides explicitly.</p>
    <div class="form-row"><label for="mip-observation">Related observation (optional)</label><select class="select" id="mip-observation"><option value="">None</option>${observations.map((o) => `<option value="${esc(o.id)}">${esc(o.category)} · ${esc(o.competitor || 'unattributed')} · ${esc(o.statement.slice(0, 60))}</option>`).join('')}</select></div>
    <div class="form-row"><label for="mip-title">Opportunity title</label><input class="input" id="mip-title" /></div>
    <div class="form-row"><label for="mip-rationale">Rationale</label><textarea class="input" id="mip-rationale" rows="2"></textarea></div>
    <div class="form-row"><label for="mip-experiment">Proposed validation experiment</label><input class="input" id="mip-experiment" /></div>
    <div class="form-actions"><button class="btn" id="mip-cancel">Cancel</button><button class="btn primary" id="mip-save">Propose opportunity</button></div>`);
  $('#mip-cancel').onclick = closeModal;
  $('#mip-save').onclick = async () => { try { await post('/api/v1/product-intelligence/opportunities', { projectId: state.projectId, observationId: $('#mip-observation').value || null, title: $('#mip-title').value.trim(), rationale: $('#mip-rationale').value.trim(), proposedExperiment: $('#mip-experiment').value.trim() || null }); closeModal(); await loadMarket(); toast('Opportunity proposed for review.'); } catch (error) { toast(error.message); } };
  $('#mip-title').focus();
}

function marketPriceText(amount, currency, period) {
  if (amount === null || amount === undefined || amount === '') return 'no price recorded';
  return String(amount) + ' ' + String(currency || '') + (period ? ' / ' + String(period) : '');
}
function marketFmtValue(value) { return value === null || value === undefined ? '—' : (typeof value === 'object' ? JSON.stringify(value) : String(value)); }
function marketIntelFiltersHtml() {
  const f = state.marketIntelFilters || {};
  return `<div class="card" style="margin-bottom:10px;"><div class="row"><strong>History &amp; linkage filters</strong><span class="muted small">Recorded data only. Track key, competitor and date bounds are sent to price-history and change-summary; track key also filters backlog linkage.</span></div>
    <div class="row" style="align-items:flex-end;">
      <div class="form-row" style="flex:1;min-width:150px;"><label for="market-intel-track">Track key (exact)</label><input class="input" id="market-intel-track" value="${esc(f.trackKey || '')}" maxlength="160" /></div>
      <div class="form-row" style="flex:1;min-width:150px;"><label for="market-intel-competitor">Competitor (exact)</label><input class="input" id="market-intel-competitor" value="${esc(f.competitor || '')}" maxlength="160" /></div>
      <div class="form-row" style="flex:1;min-width:170px;"><label for="market-intel-from">From (ISO, inclusive)</label><input class="input" id="market-intel-from" value="${esc(f.from || '')}" placeholder="2026-12-01T00:00:00Z" /></div>
      <div class="form-row" style="flex:1;min-width:170px;"><label for="market-intel-to">To (ISO, inclusive)</label><input class="input" id="market-intel-to" value="${esc(f.to || '')}" placeholder="2026-12-31T23:59:59Z" /></div>
      <button class="btn small" data-market-intel-filter>Apply filters</button>
    </div></div>`;
}
function marketSnapshotsPanelHtml(res) {
  const snapshots = Array.isArray(res?.snapshots) ? res.snapshots : [];
  const err = res?.__error || '';
  const sourceOptions = (state.marketSources || []).map((s) => `<option value="${esc(s.id)}">${esc(s.title || s.url)}</option>`).join('');
  const sourceName = (id) => (state.marketSources || []).find((s) => s.id === id)?.title || id;
  const rows = snapshots.map((s) => `<tr><td><code>${esc(s.snapshotId)}</code></td><td>${esc(sourceName(s.sourceId))}</td><td>${esc(fmtTime(s.observedAt))}</td><td>${esc(s.itemCount)}</td><td>${esc(s.collectionMethod)}</td><td>${esc(s.collectedBy)}</td></tr>`).join('');
  return `<div class="card" style="margin-bottom:10px;"><div class="row"><strong>Snapshot history &amp; changes</strong><span class="badge neutral">${snapshots.length} snapshot(s)</span><span class="muted small">Manual snapshots ordered by observedAt — no live refresh, fetch or schedule.</span></div>
    ${err ? `<div class="muted small" style="margin-top:5px;">Snapshot history unavailable on this runtime: ${esc(err)}</div>` : rows ? `<div style="overflow-x:auto;margin-top:7px;"><table class="cmp"><thead><tr><th>Snapshot</th><th>Source</th><th>Observed</th><th>Items</th><th>Method</th><th>Collected by</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="muted small" style="margin-top:5px;">No snapshots recorded yet. Use Record snapshot to capture the complete tracked set for one source.</div>'}
    <div class="row" style="margin-top:8px;align-items:flex-end;">
      <div class="form-row" style="flex:1;min-width:180px;"><label for="market-diff-source">Diff source</label><select class="select" id="market-diff-source">${sourceOptions || '<option value="">No sources</option>'}</select></div>
      <div class="form-row" style="flex:1;min-width:180px;"><label for="market-diff-from">From snapshot</label><select class="select" id="market-diff-from"><option value="">previous snapshot (default)</option></select></div>
      <div class="form-row" style="flex:1;min-width:180px;"><label for="market-diff-to">To snapshot</label><select class="select" id="market-diff-to"><option value="">latest snapshot (default)</option></select></div>
      <button class="btn small" data-market-snapshot-diff-run>Compare snapshots</button>
    </div>
    <div id="market-snapshot-diff-result" role="region" aria-live="polite" style="margin-top:8px;"></div>
    <div class="muted small" style="margin-top:5px;">Default diff is the latest snapshot vs the chronologically previous snapshot for the source. No previous baseline makes all items added. Currency or period changes are shown without a converted value; unavailable deltas show —.</div>
  </div>`;
}
function syncMarketDiffSelectors() {
  const sourceId = $('#market-diff-source')?.value || '';
  for (const [selId, placeholder] of [['market-diff-from', 'previous snapshot (default)'], ['market-diff-to', 'latest snapshot (default)']]) {
    const sel = document.getElementById(selId); if (!sel) continue;
    const previous = sel.value;
    sel.innerHTML = `<option value="">${placeholder}</option>` + (state.marketSnapshots || []).filter((s) => s.sourceId === sourceId).map((s) => `<option value="${esc(s.snapshotId)}">${esc(fmtTime(s.observedAt))} · ${esc(s.snapshotId)} · ${esc(s.itemCount)} items</option>`).join('');
    if (Array.from(sel.options).some((o) => o.value === previous)) sel.value = previous;
  }
}
function marketSnapshotReceiptHtml(r) {
  if (!r) return '';
  const c = r.counts || {};
  const changedFields = r.changedFields || {};
  const priceChanges = Array.isArray(r.priceChanges) ? r.priceChanges : [];
  const fieldSummary = Object.entries(changedFields).filter(([, n]) => n > 0).map(([k, n]) => `<span class="badge orange">${esc(k)} ${esc(n)}</span>`).join(' ') || '<span class="muted small">none</span>';
  return `<div class="card" style="margin-top:10px;"><div class="row"><span class="badge ${r.replay ? 'blue' : 'green'}">${r.replay ? 'replay — nothing inserted' : 'snapshot recorded'}</span><strong>${esc(r.itemCount ?? (r.items || []).length)} item(s)</strong>${r.identical ? '<span class="badge green">identical — no changes recorded</span>' : ''}</div>
    <div class="row" style="margin-top:5px;"><span class="badge green">added ${esc(c.added ?? 0)}</span><span class="badge red">removed ${esc(c.removed ?? 0)}</span><span class="badge orange">changed ${esc(c.changed ?? 0)}</span><span class="badge neutral">unchanged ${esc(c.unchanged ?? 0)}</span></div>
    <div class="muted small" style="margin-top:5px;">snapshot <code>${esc(r.snapshotId || '—')}</code> · method ${esc(r.collectionMethod || '—')} · collected by ${esc(r.collectedBy || '—')} · observed ${esc(r.observedAt ? fmtTime(r.observedAt) : '—')} · inserted ${esc(r.inserted ?? 0)} · existing ${esc(r.existing ?? 0)}</div>
    <div class="muted small" style="margin-top:3px;">previous: ${r.previous ? `<code>${esc(r.previous.snapshotId || '—')}</code> · observed ${esc(r.previous.observedAt ? fmtTime(r.previous.observedAt) : '—')}` : 'none — first recorded snapshot'}</div>
    <div class="muted small" style="margin-top:3px;">Changed fields: ${fieldSummary}${priceChanges.length ? ` · price changes ${priceChanges.length}` : ''}</div>
    ${r.note ? `<div class="muted small" style="margin-top:5px;">${esc(r.note)}</div>` : ''}
  </div>`;
}
function marketSnapshotDiffHtml(d) {
  if (!d) return '';
  const counts = d.counts || {};
  const added = Array.isArray(d.added) ? d.added : [];
  const removed = Array.isArray(d.removed) ? d.removed : [];
  const changed = Array.isArray(d.changed) ? d.changed : [];
  const priceChanges = Array.isArray(d.priceChanges) ? d.priceChanges : [];
  const itemRows = (items) => items.map((it) => `<tr><td><code>${esc(it.trackKey)}</code></td><td>${esc(it.competitor || '—')}</td><td>${esc(it.category || '—')}</td><td>${esc(it.statement || '—')}</td><td>${esc(marketPriceText(it.priceAmount, it.priceCurrency, it.pricePeriod))}</td></tr>`).join('');
  const changedRows = changed.map((c) => `<tr><td><code>${esc(c.trackKey)}</code></td><td>${(c.fields || []).map((f) => `<span class="badge orange">${esc(f)}</span>`).join(' ') || '—'}</td><td>${(c.fields || []).map((f) => `<div><code>${esc(f)}</code>: ${esc(marketFmtValue(c.before?.[f]))} → ${esc(marketFmtValue(c.after?.[f]))}</div>`).join('') || '—'}</td><td>${c.priceChange ? `${esc(marketPriceText(c.priceChange.from?.amount, c.priceChange.from?.currency, c.priceChange.from?.period))} → ${esc(marketPriceText(c.priceChange.to?.amount, c.priceChange.to?.currency, c.priceChange.to?.period))}<div class="muted small">amount Δ ${c.priceChange.amountDelta == null ? '—' : esc(c.priceChange.amountDelta)} · % Δ ${c.priceChange.percentChange == null ? '—' : esc(c.priceChange.percentChange)}${c.priceChange.currencyChanged ? ' · currency changed' : ''}${c.priceChange.periodChanged ? ' · period changed' : ''}</div>` : '—'}</td></tr>`).join('');
  const priceRows = priceChanges.map((p) => `<tr><td><code>${esc(p.trackKey)}</code></td><td>${esc(marketPriceText(p.from?.amount, p.from?.currency, p.from?.period))}</td><td>${esc(marketPriceText(p.to?.amount, p.to?.currency, p.to?.period))}</td><td>${p.amountDelta == null ? '—' : esc(p.amountDelta)}</td><td>${p.percentChange == null ? '—' : esc(p.percentChange)}</td><td>${p.currencyChanged ? '<span class="badge orange">currency changed</span>' : ''}${p.periodChanged ? ' <span class="badge orange">period changed</span>' : ''}${p.appeared ? ' <span class="badge blue">appeared</span>' : ''}${p.disappeared ? ' <span class="badge blue">disappeared</span>' : ''}${!(p.currencyChanged || p.periodChanged || p.appeared || p.disappeared) ? '—' : ''}</td></tr>`).join('');
  return `<div class="card" style="box-shadow:none;padding:11px;">
    <div class="muted small">from ${d.from ? `<code>${esc(d.from.snapshotId || '—')}</code> (${esc(fmtTime(d.from.observedAt))})` : 'no previous snapshot'} → to <code>${esc(d.to?.snapshotId || '—')}</code> (${esc(d.to?.observedAt ? fmtTime(d.to.observedAt) : '—')})</div>
    <div class="row" style="margin-top:5px;"><span class="badge green">added ${esc(counts.added ?? 0)}</span><span class="badge red">removed ${esc(counts.removed ?? 0)}</span><span class="badge orange">changed ${esc(counts.changed ?? 0)}</span><span class="badge neutral">unchanged ${esc(counts.unchanged ?? 0)}</span>${d.identical ? '<span class="badge green">identical — no changes recorded</span>' : ''}<span class="muted small">before ${esc(d.beforeCount ?? '—')} · after ${esc(d.afterCount ?? '—')}</span></div>
    ${d.note ? `<div class="muted small" style="margin-top:4px;">${esc(d.note)}</div>` : ''}
    ${added.length ? `<div class="section-heading muted small" style="margin-top:7px;">Added (${added.length})</div><div style="overflow-x:auto;"><table class="cmp"><thead><tr><th>Track</th><th>Competitor</th><th>Category</th><th>Statement</th><th>Price</th></tr></thead><tbody>${itemRows(added)}</tbody></table></div>` : ''}
    ${removed.length ? `<div class="section-heading muted small" style="margin-top:7px;">Removed (${removed.length})</div><div style="overflow-x:auto;"><table class="cmp"><thead><tr><th>Track</th><th>Competitor</th><th>Category</th><th>Statement</th><th>Price</th></tr></thead><tbody>${itemRows(removed)}</tbody></table></div>` : ''}
    ${changed.length ? `<div class="section-heading muted small" style="margin-top:7px;">Changed (${changed.length})</div><div style="overflow-x:auto;"><table class="cmp"><thead><tr><th>Track</th><th>Fields</th><th>Before → after</th><th>Price change</th></tr></thead><tbody>${changedRows}</tbody></table></div>` : ''}
    ${priceChanges.length ? `<div class="section-heading muted small" style="margin-top:7px;">Price changes (${priceChanges.length})</div><div style="overflow-x:auto;"><table class="cmp"><thead><tr><th>Track</th><th>Before</th><th>After</th><th>Amount Δ</th><th>% Δ</th><th>Flags</th></tr></thead><tbody>${priceRows}</tbody></table></div>` : ''}
    ${!added.length && !removed.length && !changed.length ? '<div class="muted small" style="margin-top:6px;">No changes recorded between these snapshots.</div>' : ''}
  </div>`;
}
function marketPriceHistoryPanelHtml(res) {
  if (!res || res.__error) return `<div class="card" style="margin-bottom:10px;"><strong>Price history</strong><div class="muted small" style="margin-top:4px;">Price history unavailable on this runtime: ${esc(res?.__error || 'no response')}</div></div>`;
  const totals = res.totals || {}; const tracks = Array.isArray(res.tracks) ? res.tracks : [];
  const trackHtml = tracks.map((t) => {
    const points = Array.isArray(t.points) ? t.points : [];
    const pointRows = points.map((p) => `<tr><td>${esc(fmtTime(p.observedAt))}</td><td>${esc(marketPriceText(p.priceAmount, p.priceCurrency, p.pricePeriod))}</td><td>${esc(p.verificationStatus || '—')}</td><td>${(Array.isArray(p.changedFields) ? p.changedFields : []).map((f) => `<span class="badge orange">${esc(f)}</span>`).join(' ') || '—'}</td><td>${p.priceChange ? `${p.priceChange.amountDelta == null ? '—' : esc(p.priceChange.amountDelta)} / ${p.priceChange.percentChange == null ? '—' : esc(p.priceChange.percentChange)}${p.priceChange.currencyChanged ? ' · currency changed' : ''}${p.priceChange.periodChanged ? ' · period changed' : ''}${p.priceChange.appeared ? ' · appeared' : ''}${p.priceChange.disappeared ? ' · disappeared' : ''}` : '—'}</td></tr>`).join('');
    return `<details class="card" style="margin-bottom:8px;padding:10px 12px;box-shadow:none;"><summary style="cursor:pointer;"><strong>${esc(t.trackKey)}</strong> <span class="muted small">· source ${esc(t.sourceId)} · ${esc(t.observationCount ?? points.length)} observation(s) · current ${esc(marketPriceText(t.currentPrice?.amount, t.currentPrice?.currency, t.currentPrice?.period))} · price changes ${esc(t.priceChanges?.length ?? 0)}</span></summary>
      <div class="muted small" style="margin-top:4px;">first ${esc(fmtTime(t.firstObservedAt))} · last ${esc(fmtTime(t.lastObservedAt))} · latest ${esc(t.latest?.competitor || 'unattributed')} — ${esc(t.latest?.statement || '—')}</div>
      ${pointRows ? `<div style="overflow-x:auto;margin-top:6px;"><table class="cmp"><thead><tr><th>Observed</th><th>Price</th><th>Review</th><th>Changed fields</th><th>Amount Δ / % Δ</th></tr></thead><tbody>${pointRows}</tbody></table></div>` : '<div class="muted small">No price points in this window.</div>'}
    </details>`;
  }).join('');
  return `<div class="card" style="margin-bottom:10px;"><div class="row"><strong>Price history</strong><span class="badge neutral">tracks ${esc(totals.tracks ?? tracks.length)}</span><span class="badge neutral">points ${esc(totals.points ?? 0)}</span><span class="badge orange">price changes ${esc(totals.priceChanges ?? 0)}</span><span class="badge red">increases ${esc(totals.priceIncreases ?? 0)}</span><span class="badge green">decreases ${esc(totals.priceDecreases ?? 0)}</span><span class="muted small">currency ${esc(totals.currencyChanges ?? 0)} · period ${esc(totals.periodChanges ?? 0)} · appeared ${esc(totals.appeared ?? 0)} · disappeared ${esc(totals.disappeared ?? 0)}</span></div>
    ${tracks.length ? `<div style="margin-top:8px;">${trackHtml}</div>` : '<div class="muted small" style="margin-top:5px;">No recorded priced tracks for these filters. Unpriced tracks appear in the change summary.</div>'}
    <div class="muted small" style="margin-top:5px;">${esc(res.note || 'Recorded observations only — no live refresh or currency conversion.')}</div></div>`;
}
function marketChangeSummaryHtml(res) {
  if (!res || res.__error) return `<div class="card" style="margin-bottom:10px;"><strong>Change summary</strong><div class="muted small" style="margin-top:4px;">Change summary unavailable on this runtime: ${esc(res?.__error || 'no response')}</div></div>`;
  const counts = res.counts || {}; const price = res.price || {}; const events = Array.isArray(res.events) ? res.events : [];
  const fields = Object.entries(res.byField || {}).filter(([, n]) => n > 0).map(([k, n]) => `<span class="badge orange">${esc(k)} ${esc(n)}</span>`).join(' ') || '<span class="muted small">no changed fields</span>';
  const eventHtml = events.map((e) => `<details class="card" style="padding:9px 11px;margin-bottom:6px;box-shadow:none;"><summary style="cursor:pointer;"><strong>${esc(fmtTime(e.observedAt))}</strong> <span class="badge neutral">${esc(e.sourceId)}</span>${e.baseline ? '<span class="badge blue">baseline</span>' : ''} <span class="muted small">+${esc(e.counts?.added ?? 0)} / −${esc(e.counts?.removed ?? 0)} / ~${esc(e.counts?.changed ?? 0)} / =${esc(e.counts?.unchanged ?? 0)} · price changes ${esc(e.priceChangeCount ?? 0)}</span></summary>
      <div class="muted small" style="margin-top:4px;">snapshot <code>${esc(e.snapshotId)}</code> · recorded ${esc(fmtTime(e.recordedAt))}</div>
      <div class="muted small" style="margin-top:3px;">Added: ${(e.added || []).map((x) => `<code>${esc(x)}</code>`).join(' ') || '—'}</div>
      <div class="muted small">Removed: ${(e.removed || []).map((x) => `<code>${esc(x)}</code>`).join(' ') || '—'}</div>
      <div class="muted small">Changed: ${(e.changed || []).map((x) => `<code>${esc(x.trackKey)}</code> (${esc((x.fields || []).join(', '))})`).join(' ') || '—'}</div>
    </details>`).join('');
  return `<div class="card" style="margin-bottom:10px;"><div class="row"><strong>Change summary</strong><span class="badge green">added ${esc(counts.added ?? 0)}</span><span class="badge red">removed ${esc(counts.removed ?? 0)}</span><span class="badge orange">changed ${esc(counts.changed ?? 0)}</span><span class="badge neutral">unchanged ${esc(counts.unchanged ?? 0)}</span><span class="muted small">included snapshots ${esc(res.snapshots?.included ?? 0)} · baselines ${esc(res.snapshots?.baselines ?? 0)}</span></div>
    <div class="row" style="margin-top:5px;"><span class="badge neutral">price changes ${esc(price.changes ?? 0)}</span><span class="badge red">increases ${esc(price.increases ?? 0)}</span><span class="badge green">decreases ${esc(price.decreases ?? 0)}</span><span class="muted small">currency ${esc(price.currencyChanges ?? 0)} · period ${esc(price.periodChanges ?? 0)} · appeared ${esc(price.appeared ?? 0)} · disappeared ${esc(price.disappeared ?? 0)}</span></div>
    <div class="muted small" style="margin-top:4px;">Changed fields: ${fields}</div>
    <div style="margin-top:7px;">${eventHtml || '<div class="muted small">No included snapshot events for these filters.</div>'}</div>
    <div class="muted small" style="margin-top:5px;">${esc(res.note || 'Recorded snapshots only — change counts are derived, not live monitoring.')}</div></div>`;
}
function marketBacklogLinkageHtml(res) {
  if (!res || res.__error) return `<div class="card" style="margin-bottom:10px;"><strong>Backlog linkage</strong><div class="muted small" style="margin-top:4px;">Backlog linkage unavailable on this runtime: ${esc(res?.__error || 'no response')}</div></div>`;
  const totals = res.totals || {}; const tracks = Array.isArray(res.tracks) ? res.tracks : []; const direct = Array.isArray(res.direct) ? res.direct : []; const unlinked = Array.isArray(res.unlinkedOpportunities) ? res.unlinkedOpportunities : [];
  const oppLine = (o) => `<div class="muted small" style="margin-top:3px;"><span class="badge ${o.status === 'accepted' ? 'green' : o.status === 'rejected' ? 'red' : 'neutral'}">${esc(o.status || 'unknown')}</span> <strong>${esc(o.title || o.id || '—')}</strong> <span class="muted">${esc(o.id || '')}</span>${o.ownerDecision ? ` — owner decision: ${esc(o.ownerDecision)}${o.decidedBy ? ' · ' + esc(o.decidedBy) : ''}${o.decidedAt ? ' · ' + esc(fmtTime(o.decidedAt)) : ''}` : ''}</div>`;
  const trackHtml = tracks.map((t) => `<details class="card" style="padding:10px 12px;margin-bottom:7px;box-shadow:none;"><summary style="cursor:pointer;"><strong>${esc(t.trackKey)}</strong> <span class="muted small">· source ${esc(t.sourceId)} · observations ${esc((t.observations || []).length)} · linked opportunities ${esc((t.opportunities || []).length)}${t.latestDecision ? ` · latest decision ${esc(t.latestDecision.status)}` : ' · no decision yet'}</span></summary>
    <div class="row" style="margin-top:5px;">${Object.entries(t.decisionCounts || {}).map(([k, v]) => `<span class="badge neutral">${esc(k)} ${esc(v)}</span>`).join(' ') || '<span class="muted small">No linked decisions.</span>'}</div>
    ${(t.opportunities || []).length ? (t.opportunities || []).map(oppLine).join('') : '<div class="muted small" style="margin-top:3px;">No linked opportunities for this track.</div>'}
    ${t.latestDecision ? `<div class="muted small" style="margin-top:4px;">Latest decision: ${esc(t.latestDecision.status)} · ${esc(t.latestDecision.ownerDecision || '—')} · ${esc(t.latestDecision.decidedBy || '—')}${t.latestDecision.decidedAt ? ' · ' + esc(fmtTime(t.latestDecision.decidedAt)) : ''}</div>` : ''}
    <details style="margin-top:5px;"><summary class="small muted">Observations (${(t.observations || []).length})</summary>${(t.observations || []).map((o) => `<div class="muted small" style="margin-top:3px;">${esc(fmtTime(o.observedAt))} · ${esc(o.competitor || 'unattributed')} · ${esc(o.statement || '—')} · ${esc(marketPriceText(o.priceAmount, o.priceCurrency, o.pricePeriod))}${(o.linkedOpportunityIds || []).length ? ' · linked ' + (o.linkedOpportunityIds || []).map((id) => `<code>${esc(id)}</code>`).join(' ') : ' · no linked opportunity'}</div>`).join('')}</details>
  </details>`).join('');
  const directHtml = direct.map((o) => `<div class="criterion" style="margin-top:4px;"><div class="criterion-main"><div class="criterion-title">${esc(o.competitor || 'unattributed')} · ${esc(o.statement || '—')}</div><div class="criterion-evidence">${esc(fmtTime(o.observedAt))} · ${esc(marketPriceText(o.priceAmount, o.priceCurrency, o.pricePeriod))} · ${(o.opportunities || []).map((op) => esc(op.title || op.id)).join(' · ') || 'no linked opportunity'}</div></div></div>`).join('');
  const unlinkedHtml = unlinked.map((o) => oppLine(o)).join('');
  return `<div class="card" style="margin-bottom:10px;"><div class="row"><strong>Backlog linkage</strong><span class="badge neutral">tracks ${esc(totals.tracks ?? 0)}</span><span class="badge neutral">tracked observations ${esc(totals.trackedObservations ?? 0)}</span><span class="badge neutral">direct observations ${esc(totals.directObservations ?? 0)}</span><span class="badge neutral">linked opportunities ${esc(totals.linkedOpportunities ?? 0)}</span><span class="badge neutral">unlinked opportunities ${esc(totals.unlinkedOpportunities ?? 0)}</span></div>
    <div class="muted small" style="margin-top:4px;">Read-only explicit observation_id linkage. Reading this view never creates opportunities, work items or mandatory work; accepted or rejected owner decisions remain owner decisions only.</div>
    <div class="section-heading muted small" style="margin-top:8px;">Tracked observations (${tracks.length})</div>${trackHtml || '<div class="muted small">No tracked observations for these filters.</div>'}
    <div class="section-heading muted small" style="margin-top:8px;">Direct manual links (${direct.length})</div>${directHtml || '<div class="muted small">No direct manual observations with linked opportunities.</div>'}
    <div class="section-heading muted small" style="margin-top:8px;">Unlinked opportunities (${unlinked.length})</div>${unlinkedHtml || '<div class="muted small">No unlinked opportunities.</div>'}
    <div class="muted small" style="margin-top:5px;">${esc(res.note || 'Read-only linkage.')}</div></div>`;
}
function addMarketSnapshotRow(item = {}) {
  const host = $('#market-snapshot-rows'); if (!host) return;
  const row = document.createElement('div');
  row.className = 'card'; row.dataset.marketSnapshotRow = ''; row.style.cssText = 'padding:10px;margin-bottom:8px;box-shadow:none;';
  const categoryOptions = PI_CATEGORIES.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  row.innerHTML = `<div class="row" style="align-items:flex-end;"><div class="form-row" style="flex:1;min-width:150px;"><label>Track key</label><input class="input" data-market-snapshot-field="trackKey" maxlength="160" placeholder="acme-pro-monthly" /></div><div class="form-row" style="flex:1;min-width:140px;"><label>Competitor / product</label><input class="input" data-market-snapshot-field="competitor" maxlength="160" /></div><div class="form-row" style="width:140px;"><label>Category</label><select class="select" data-market-snapshot-field="category">${categoryOptions}</select></div><button type="button" class="btn small ghost" data-market-snapshot-remove>Remove row</button></div>
    <div class="form-row"><label>Statement (required)</label><textarea class="input" data-market-snapshot-field="statement" rows="2" maxlength="6000"></textarea></div>
    <div class="form-row"><label>Evidence excerpt / notes (optional)</label><textarea class="input" data-market-snapshot-field="evidenceExcerpt" rows="2" maxlength="6000"></textarea></div>
    <div class="row" style="align-items:flex-end;"><div class="form-row" style="width:130px;"><label>Price amount</label><input class="input" data-market-snapshot-field="priceAmount" type="number" min="0" step="any" /></div><div class="form-row" style="width:120px;"><label>Currency</label><input class="input" data-market-snapshot-field="priceCurrency" maxlength="12" placeholder="USD" /></div><div class="form-row" style="width:120px;"><label>Period</label><input class="input" data-market-snapshot-field="pricePeriod" maxlength="80" placeholder="month" /></div><div class="form-row" style="flex:1;min-width:120px;"><label>Market</label><input class="input" data-market-snapshot-field="market" maxlength="160" /></div><div class="form-row" style="width:120px;"><label>Confidence (0–1)</label><input class="input" data-market-snapshot-field="confidence" type="number" min="0" max="1" step="0.05" placeholder="0.5" /></div></div>`;
  const set = (field, value) => { const el = row.querySelector(`[data-market-snapshot-field="${field}"]`); if (el && value !== null && value !== undefined) el.value = String(value); };
  for (const field of ['trackKey', 'competitor', 'category', 'statement', 'evidenceExcerpt', 'priceAmount', 'priceCurrency', 'pricePeriod', 'market', 'confidence']) if (item[field] !== null && item[field] !== undefined) set(field, item[field]);
  const categoryEl = row.querySelector('[data-market-snapshot-field="category"]'); if (categoryEl && !categoryEl.value) categoryEl.value = PI_CATEGORIES[0];
  row.querySelector('[data-market-snapshot-remove]').onclick = () => row.remove();
  host.appendChild(row);
}
async function loadMarketSnapshotSeed() {
  const sourceId = $('#market-snapshot-source')?.value || ''; const host = $('#market-snapshot-rows'); const note = $('#market-snapshot-seed-note');
  if (!host) return;
  host.innerHTML = '';
  if (!sourceId) { addMarketSnapshotRow(); return; }
  if (note) note.textContent = 'Loading the latest snapshot for this source…';
  try {
    const q = new URLSearchParams({ projectId: state.projectId, sourceId, includeItems: 'true' });
    const data = await api('/api/v1/product-intelligence/snapshots?' + q.toString());
    const snaps = Array.isArray(data.snapshots) ? data.snapshots : [];
    const latest = snaps.length ? snaps[snaps.length - 1] : null;
    if (latest && Array.isArray(latest.items) && latest.items.length) {
      latest.items.forEach((it) => addMarketSnapshotRow(it));
      if (note) note.textContent = `Seeded from the latest snapshot of this source (observed ${fmtTime(latest.observedAt)} — ${latest.items.length} item(s)). This snapshot is the complete tracked set: remove a row to mark it removed.`;
    } else {
      addMarketSnapshotRow();
      if (note) note.textContent = 'No earlier snapshot for this source — starting from a blank observation row. This snapshot is the complete tracked set.';
    }
  } catch (error) {
    addMarketSnapshotRow();
    if (note) note.textContent = 'Latest snapshot unavailable (' + error.message + ') — starting from a blank row.';
  }
}
function collectMarketSnapshotBody() {
  if (!state.projectId) throw new Error('Select an explicit project first.');
  const sourceId = $('#market-snapshot-source')?.value || '';
  if (!sourceId) throw new Error('Choose a source for this snapshot.');
  const rows = Array.from(document.querySelectorAll('#market-snapshot-rows [data-market-snapshot-row]'));
  const observations = [];
  rows.forEach((row, index) => {
    const get = (field) => row.querySelector(`[data-market-snapshot-field="${field}"]`)?.value ?? '';
    const trackKey = get('trackKey').trim(); const statement = get('statement').trim();
    const rest = ['competitor', 'evidenceExcerpt', 'priceAmount', 'priceCurrency', 'pricePeriod', 'market', 'confidence'].map((f) => get(f).trim()).join('');
    if (!trackKey && !statement && !rest) return;
    const label = `Row ${index + 1}`;
    if (!trackKey) throw new Error(`${label}: trackKey is required.`);
    if (!statement) throw new Error(`${label}: statement is required.`);
    const priceRaw = get('priceAmount').trim();
    let priceAmount = null;
    if (priceRaw !== '') { priceAmount = Number(priceRaw); if (!Number.isFinite(priceAmount) || priceAmount < 0) throw new Error(`${label}: price amount must be a non-negative number or blank (no price recorded).`); }
    const confidenceRaw = get('confidence').trim();
    const confidence = confidenceRaw === '' ? 0.5 : Number(confidenceRaw);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw new Error(`${label}: confidence must be between 0 and 1.`);
    const item = { trackKey, category: get('category') || PI_CATEGORIES[0], statement, confidence };
    for (const field of ['competitor', 'evidenceExcerpt', 'priceCurrency', 'pricePeriod', 'market']) { const value = get(field).trim(); if (value) item[field] = value; }
    if (priceAmount !== null) item.priceAmount = priceAmount;
    observations.push(item);
  });
  if (!observations.length) throw new Error('Add at least one observation row.');
  const body = { projectId: state.projectId, sourceId, method: $('#market-snapshot-method')?.value || 'manual_check', collectedBy: ($('#market-snapshot-collected-by')?.value || '').trim() || 'owner', observations };
  const observedAt = ($('#market-snapshot-observed')?.value || '').trim();
  if (observedAt) body.observedAt = observedAt;
  return body;
}
async function runMarketSnapshotCapture() {
  const resultEl = $('#market-snapshot-result');
  try {
    const body = collectMarketSnapshotBody();
    const r = await post('/api/v1/product-intelligence/snapshots', body);
    if (resultEl) resultEl.innerHTML = marketSnapshotReceiptHtml(r);
    toast(r.replay ? 'Snapshot already recorded — replay returned, nothing inserted.' : `Snapshot recorded: ${r.itemCount ?? body.observations.length} item(s), added ${r.counts?.added ?? 0}, removed ${r.counts?.removed ?? 0}, changed ${r.counts?.changed ?? 0}.`);
    await loadMarket();
  } catch (error) {
    if (resultEl) resultEl.innerHTML = `<div class="card" style="margin-top:10px;"><span class="badge red">Snapshot not recorded</span> <span class="small">${esc(error.message)}</span></div>`;
    toast(error.message);
  }
}
function openMarketSnapshotModal() {
  if (!state.projectId) { toast('Select an explicit project first.'); return; }
  const sources = state.marketSources || [];
  if (!sources.length) { toast('Record a source first.'); return; }
  openWideModal(`<h2 id="v3-modal-title">Record manual snapshot</h2>
    <p>Record the complete set of tracked observations for one source at one observed time. This is owner-supplied manual data — no URL is fetched, no network call is made and no scheduler runs. Items omitted from this snapshot are reported as removed when compared with the previous snapshot of the source.</p>
    <div class="row"><div class="form-row" style="flex:1;min-width:220px;"><label for="market-snapshot-source">Source</label><select class="select" id="market-snapshot-source">${sources.map((s) => `<option value="${esc(s.id)}">${esc(s.title || s.url)} · ${esc(s.publisher || '')}</option>`).join('')}</select></div><div class="form-row" style="flex:1;min-width:200px;"><label for="market-snapshot-observed">Observed at (optional ISO; blank = now)</label><input class="input" id="market-snapshot-observed" placeholder="2026-12-21T10:00:00Z" /></div><div class="form-row" style="width:160px;"><label for="market-snapshot-method">Method</label><select class="select" id="market-snapshot-method">${['manual_check','owner_upload','owner_note','other'].map((m) => `<option value="${m}">${m}</option>`).join('')}</select></div><div class="form-row" style="width:150px;"><label for="market-snapshot-collected-by">Collected by</label><input class="input" id="market-snapshot-collected-by" maxlength="160" value="owner" /></div></div>
    <div class="muted small" id="market-snapshot-seed-note" style="margin-top:4px;">Loading the latest snapshot for this source…</div>
    <div class="row" style="margin-top:6px;"><button class="btn small" id="market-snapshot-add-row" type="button">＋ Add observation row</button><span class="muted small">Every row is part of the complete snapshot; only priced rows require a currency.</span></div>
    <div id="market-snapshot-rows" style="max-height:42vh;overflow:auto;margin-top:8px;"></div>
    <div id="market-snapshot-result" role="region" aria-live="polite"></div>
    <div class="form-actions"><button class="btn" id="market-snapshot-cancel">Close</button><button class="btn primary" id="market-snapshot-save">Record snapshot</button></div>`);
  $('#market-snapshot-cancel').onclick = closeModal;
  $('#market-snapshot-add-row').onclick = () => addMarketSnapshotRow();
  $('#market-snapshot-source').onchange = () => { const resultEl = $('#market-snapshot-result'); if (resultEl) resultEl.innerHTML = ''; loadMarketSnapshotSeed(); };
  $('#market-snapshot-save').onclick = () => runMarketSnapshotCapture();
  loadMarketSnapshotSeed();
}
async function runMarketSnapshotDiff() {
  const out = $('#market-snapshot-diff-result');
  try {
    if (!state.projectId) throw new Error('Select an explicit project first.');
    const sourceId = $('#market-diff-source')?.value || '';
    if (!sourceId) throw new Error('Choose a snapshot source to compare.');
    const from = $('#market-diff-from')?.value || ''; const to = $('#market-diff-to')?.value || '';
    const q = new URLSearchParams({ projectId: state.projectId, sourceId });
    if (from) q.set('fromSnapshotId', from); if (to) q.set('toSnapshotId', to);
    if (out) out.innerHTML = '<div class="muted small">Comparing recorded snapshots…</div>';
    const d = await api('/api/v1/product-intelligence/snapshot-diff?' + q.toString());
    if (out) out.innerHTML = marketSnapshotDiffHtml(d);
  } catch (error) {
    if (out) out.innerHTML = `<div class="card" style="box-shadow:none;padding:11px;"><span class="badge red">Snapshot diff unavailable</span> <span class="small">${esc(error.message)}</span></div>`;
  }
}

const DESIGN_TOKEN_TYPES = ['color','typography','spacing','radius','motion','shadow','other'];
function safeDesignColor(value) { const v = String(value || '').trim(); if (!v) return null; return (/^#[0-9a-fA-F]{3,8}$/.test(v) || /^rgba?\([0-9\s.,%]+\)$/i.test(v) || /^hsla?\([0-9\s.,%deg]+\)$/i.test(v) || /^[a-zA-Z]{3,20}$/.test(v)) ? v : null; }
function safeDesignRadius(value) { const v = String(value || '').trim(); return /^\d+(\.\d+)?(px|rem|em|%)$/.test(v) ? v : '12px'; }
function designPreviewHtml(s) {
  const pick = (re, theme, fallback) => { const token = s.tokens.find((t) => t.tokenType === 'color' && re.test(t.name)); const value = token ? safeDesignColor(theme === 'dark' ? token.darkValue : token.lightValue) : null; return value || fallback; };
  const radiusToken = s.tokens.find((t) => t.tokenType === 'radius' && safeDesignRadius(t.value) !== '12px'); const radius = radiusToken ? safeDesignRadius(radiusToken.value) : '12px';
  const themes = [['light', 'Light preview'], ['dark', 'Dark preview']];
  const panels = themes.map(([theme, label]) => { const bg = pick(/background|surface|^bg/i, theme, theme === 'dark' ? '#241e19' : '#f5f1e9'); const ink = pick(/text|ink|foreground/i, theme, theme === 'dark' ? '#f1e7d8' : '#33291f'); const accent = pick(/primary|accent|brand/i, theme, theme === 'dark' ? '#e29661' : '#c96b32'); const border = pick(/border|line|outline/i, theme, theme === 'dark' ? '#5a4a3b' : '#d9c7ad'); return `<div data-ds-preview="${theme}" style="background:${bg};color:${ink};border:1px solid ${border};border-radius:${radius};padding:14px;min-height:132px;"><div class="small" style="opacity:.72;margin-bottom:6px;">${label}</div><strong style="font-size:17px;">Build with recorded tokens</strong><p class="small" style="margin:5px 0 10px;">Warm surfaces, readable text, named accent.</p><span style="display:inline-block;background:${accent};color:${bg};border-radius:${radius};padding:7px 11px;font-size:13px;font-weight:600;">Primary action</span></div>`; }).join('');
  const swatches = s.tokens.filter((t) => t.tokenType === 'color').map((t) => { const l = safeDesignColor(t.lightValue), d = safeDesignColor(t.darkValue); return `<span class="badge neutral" title="Recorded color token">${esc(t.name)}${l ? `<span style="display:inline-block;width:10px;height:10px;border-radius:3px;margin:0 3px 0 5px;background:${l};vertical-align:middle;"></span>` : ''}${d ? `<span style="display:inline-block;width:10px;height:10px;border-radius:3px;margin-left:2px;background:${d};vertical-align:middle;"></span>` : ''}</span>`; }).join('');
  return `<div style="margin-top:10px;padding-top:9px;border-top:1px dashed var(--line, #d9c7ad);"><div class="muted small" style="margin-bottom:6px;"><strong>Token preview</strong> — browser approximation from recorded light/dark tokens; not screenshot diff, source edit or publishing.</div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:9px;">${panels}</div>${swatches ? `<div class="row" style="gap:5px;margin-top:8px;">${swatches}</div>` : '<div class="muted small" style="margin-top:6px;">Add color tokens with light/dark values to see swatches.</div>'}</div>`;
}
async function loadDesign() {
  if (!state.projectId) { $('#v3-view').innerHTML = '<div class="view-inner"><div class="empty"><h3>Select a project</h3><p>Design systems are project-scoped.</p></div></div>'; return; }
  const data = await api('/api/v1/design/systems' + projectQuery());
  const systems = data.systems || []; state.designSystems = systems;
  const cards = systems.length ? systems.map((s) => `<div class="card" style="margin-bottom:10px;">
      <div class="row"><span class="status st-${s.status === 'approved' ? 'done' : 'in_progress'}">${esc(s.status)}</span><strong style="flex:1;">${esc(s.name)}</strong><span class="badge ${s.review.readyForReview ? 'green' : 'orange'}">${s.review.readyForReview ? 'review checks clear' : 'review attention'}</span></div>
      <div class="muted small" style="margin-top:5px;">${esc(s.direction || 'No design direction recorded')}</div>
      <div class="row" style="margin-top:6px;">${s.tokens.map((t) => `<span class="badge neutral">${esc(t.name)}${t.lightValue || t.darkValue ? ' · ' + esc(t.lightValue || t.darkValue) + (t.darkValue ? '/' + esc(t.darkValue) : '') : ' · ' + esc(t.value || '')}</span>`).join('') || '<span class="muted small">No tokens.</span>'}</div>
      <div class="muted small" style="margin-top:5px;"><strong>Components:</strong> ${s.components.map((c) => esc(c.name) + ' (' + esc(c.status) + ')').join(', ') || 'none'}</div>
      ${designPreviewHtml(s)}
      <div class="muted small" style="margin-top:5px;"><strong>Review checks:</strong> ${s.review.checks.map((c) => `<span class="badge ${c.status === 'ok' ? 'green' : c.status === 'warning' ? 'orange' : 'neutral'}">${esc(c.id)}</span>`).join(' ')}</div>
      ${s.annotations.length ? `<details style="margin-top:6px;"><summary class="small muted">Annotations (${s.annotations.length})</summary>${s.annotations.map((a) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title">${esc(a.comment)}</div><div class="criterion-evidence">${esc(a.status)} · ${esc(a.componentName || a.selector || '')} · ${esc(a.viewport || '')} · ${esc(a.theme)} · ${esc(a.language)}${a.evidence ? ' · ' + esc(a.evidence) : ''}</div></div>${['open','accepted'].includes(a.status) ? `<button class="btn small" data-design-resolve="${esc(a.id)}">Resolve</button>` : ''}</div>`).join('')}</details>` : ''}
      <div class="row" style="margin-top:9px;"><button class="btn small" data-design-token="${esc(s.id)}">+ Token</button><button class="btn small" data-design-component="${esc(s.id)}">+ Component</button><button class="btn small" data-design-annotation="${esc(s.id)}">+ Annotation</button><button class="btn small" data-design-css="${esc(s.id)}">Export CSS</button><button class="btn small" data-design-contrast="${esc(s.id)}">Contrast</button><button class="btn small" data-design-compare="${esc(s.id)}">Compare with…</button>${s.status === 'draft' ? `<button class="btn small primary" data-design-approve="${esc(s.id)}">Approve system</button>` : ''}</div>
    </div>`).join('') : '<div class="empty"><h3>No design systems yet</h3><p>Create a project-scoped design system with tokens, components and visual annotations. Checks are explicit facts; approval never edits source code or publishes assets.</p></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Shall Design Studio</h2><p>Design systems, tokens, component inventory and visual annotations. Checks are explicit; no arbitrary design score and no automatic source changes.</p></div><button class="btn primary" data-design-new>＋ New design system</button></div>${cards}</div>`;
}
function designCssIssuesHtml(items, empty) {
  return listOrNone(items, (x) => `<div class="criterion" style="margin-top:5px;"><div class="criterion-main"><div class="criterion-title"><code>${esc(x.tokenType || '')}</code> · ${esc(x.name || x.cssName || '—')} <span class="badge ${x.reason === 'dark_value_missing' ? 'orange' : 'neutral'}">${esc(x.reason || 'issue')}</span></div><div class="criterion-evidence">theme ${esc(x.theme || '—')}${x.cssName ? ' · ' + esc(x.cssName) : ''} — ${esc(x.detail || 'No additional detail.')}</div></div></div>`, empty);
}
function designTokenDiffHtml(d) {
  const s = d.summary || {};
  const added = Array.isArray(d.added) ? d.added : [];
  const removed = Array.isArray(d.removed) ? d.removed : [];
  const changed = Array.isArray(d.changed) ? d.changed : [];
  const tokenRows = (rows) => rows.map((t) => `<tr><td>${esc(t.tokenType)}</td><td><code>${esc(t.name)}</code></td><td>${esc(t.value ?? '—')}</td><td>${esc(t.lightValue ?? '—')}</td><td>${esc(t.darkValue ?? '—')}</td></tr>`).join('');
  const changedRows = changed.map((c) => `<tr><td>${esc(c.tokenType)}</td><td><code>${esc(c.name)}</code></td><td>${esc((c.fields || []).join(', ') || '—')}</td><td>${(c.fields || []).map((f) => `<div><code>${esc(f)}</code>: ${esc(c.before?.[f] ?? '—')} → ${esc(c.after?.[f] ?? '—')}</div>`).join('') || '—'}</td></tr>`).join('');
  const noChanges = s.hasChanges === false || (!added.length && !removed.length && !changed.length);
  return `<div class="row" style="margin-top:8px;"><span class="badge green">added ${esc(s.added ?? 0)}</span><span class="badge red">removed ${esc(s.removed ?? 0)}</span><span class="badge orange">changed ${esc(s.changed ?? 0)}</span><span class="badge neutral">unchanged ${esc(s.unchanged ?? 0)}</span><span class="muted small">before ${esc(s.totalBefore ?? '—')} tokens · after ${esc(s.totalAfter ?? '—')} tokens</span></div>
    ${noChanges ? '<div class="card" style="margin-top:8px;"><strong>No token value changes</strong><div class="muted small" style="margin-top:4px;">The recorded token values are identical for these snapshots.</div></div>' : ''}
    ${added.length ? `<div style="margin-top:8px;"><div class="section-heading muted small">Added (${added.length})</div><div style="overflow-x:auto;"><table class="cmp"><thead><tr><th>Type</th><th>Name</th><th>Value</th><th>Light</th><th>Dark</th></tr></thead><tbody>${tokenRows(added)}</tbody></table></div></div>` : ''}
    ${removed.length ? `<div style="margin-top:8px;"><div class="section-heading muted small">Removed (${removed.length})</div><div style="overflow-x:auto;"><table class="cmp"><thead><tr><th>Type</th><th>Name</th><th>Value</th><th>Light</th><th>Dark</th></tr></thead><tbody>${tokenRows(removed)}</tbody></table></div></div>` : ''}
    ${changed.length ? `<div style="margin-top:8px;"><div class="section-heading muted small">Changed (${changed.length})</div><div style="overflow-x:auto;"><table class="cmp"><thead><tr><th>Type</th><th>Name</th><th>Fields</th><th>Before → after</th></tr></thead><tbody>${changedRows}</tbody></table></div></div>` : ''}
    <div class="muted small" style="margin-top:8px;">${esc(d.policy || 'Data-level comparison of recorded token values only.')}</div>`;
}
async function openDesignCss(systemId) {
  try {
    const payload = await api(`/api/v1/design/systems/${encodeURIComponent(systemId)}/tokens/css${projectQuery()}`);
    const counts = payload.counts || {}; const css = typeof payload.css === 'string' ? payload.css : '';
    openWideModal(`<h2 id="v3-modal-title">Design CSS export — ${esc(payload.name || 'Design system')}</h2>
      <p>Token-level CSS custom-property export only — not a screenshot or visual regression, and never edits source.</p>
      <div class="row"><span class="badge neutral">tokens ${esc(counts.tokens ?? 0)}</span><span class="badge green">emitted ${esc(counts.emitted ?? 0)}</span><span class="badge ${counts.skipped ? 'orange' : 'neutral'}">skipped ${esc(counts.skipped ?? 0)}</span><span class="badge ${counts.warnings ? 'orange' : 'neutral'}">warnings ${esc(counts.warnings ?? 0)}</span><span class="muted small">${esc(counts.lightDeclarations ?? 0)} light / ${esc(counts.darkDeclarations ?? 0)} dark declarations</span></div>
      <div class="section-heading muted small" style="margin-top:9px;">Generated CSS</div>
      <pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:32vh;overflow:auto;">${css ? esc(css) : 'Nothing emitted — no CSS declarations were generated.'}</pre>
      <details style="margin-top:8px;" ${counts.skipped ? 'open' : ''}><summary class="small muted">Skipped tokens (${esc((payload.skipped || []).length)})</summary>${designCssIssuesHtml(payload.skipped, 'No skipped tokens.')}</details>
      <details style="margin-top:6px;" ${counts.warnings ? 'open' : ''}><summary class="small muted">Warnings (${esc((payload.warnings || []).length)})</summary>${designCssIssuesHtml(payload.warnings, 'No warnings.')}</details>
      <div class="muted small" style="margin-top:8px;">${esc(payload.policy || 'CSS values are validated data only; no cascade analysis, visual diff or auto-merge is performed.')}</div>
      <div class="form-actions"><button class="btn ghost" id="design-css-close">Close</button><button class="btn" id="design-css-copy">Copy CSS</button><button class="btn primary" id="design-css-download">Export CSS file</button></div>`);
    $('#design-css-close').onclick = closeModal;
    $('#design-css-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(css); toast('CSS copied.'); }
      catch { toast('Clipboard is unavailable in this browser.'); }
    };
    $('#design-css-download').onclick = () => {
      downloadBlobText(css, 'text/css;charset=utf-8', safeDownloadName(payload.name || systemId, 'design') + '.css');
      toast('CSS file download prepared.');
    };
  } catch (error) { toast(error.message); }
}
async function openDesignContrast(systemId) {
  try {
    const d = await api(`/api/v1/design/systems/${encodeURIComponent(systemId)}/tokens/contrast${projectQuery()}`);
    const s = d.summary || {}; const rows = Array.isArray(d.results) ? d.results : [];
    const conformance = (r) => r.status !== 'evaluated' ? esc(r.detail || r.reason || 'skipped') : `Normal AA ${r.conformance.normalText.aa ? '✓' : '✗'} · AAA ${r.conformance.normalText.aaa ? '✓' : '✗'} · large AA ${r.conformance.largeText.aa ? '✓' : '✗'} · non-text ${r.conformance.nonText.aa ? '✓' : '✗'}`;
    const tr = rows.map((r) => `<tr><td>${esc(r.foreground)}</td><td>${esc(r.background)}</td><td>${esc(r.theme)}</td><td>${r.ratio == null ? '—' : esc(r.ratio) + ':1'}</td><td>${conformance(r)}</td></tr>`).join('');
    openWideModal(`<h2 id="v3-modal-title">Contrast analysis — ${esc(d.name || 'Design system')}</h2>
      <p>Deterministic WCAG math over recorded color token values only — not a DOM, screenshot or full accessibility audit.</p>
      <div class="row"><span class="badge neutral">pairs ${esc(s.pairs ?? 0)}</span><span class="badge neutral">evaluations ${esc(s.evaluations ?? 0)}</span><span class="badge green">evaluated ${esc(s.evaluated ?? 0)}</span><span class="badge ${s.skipped ? 'orange' : 'neutral'}">skipped ${esc(s.skipped ?? 0)}</span><span class="badge ${s.missing ? 'orange' : 'neutral'}">missing ${esc(s.missing ?? 0)}</span></div>
      <div style="overflow-x:auto;margin-top:8px;"><table class="cmp"><thead><tr><th>Foreground</th><th>Background</th><th>Theme</th><th>Ratio</th><th>Conformance / reason</th></tr></thead><tbody>${tr || '<tr><td colspan="5">No color token pairs to evaluate.</td></tr>'}</tbody></table></div>
      <div class="muted small" style="margin-top:8px;">${esc(d.policy || '')}</div>
      <div class="form-actions"><button class="btn" id="design-contrast-close">Close</button></div>`);
    $('#design-contrast-close').onclick = closeModal;
  } catch (error) { toast(error.message); }
}
function openDesignCompare(systemId) {
  const otherSystems = (state.designSystems || []).filter((s) => s.id !== systemId);
  if (!otherSystems.length) { toast('Create another design system in this project to compare token snapshots.'); return; }
  openWideModal(`<h2 id="v3-modal-title">Compare token snapshots</h2>
    <p>Token-level snapshot diff only — not a screenshot or visual regression, and never edits source. Nothing is adopted or merged.</p>
    <div class="form-row"><label for="design-compare-against">Compare with…</label><select class="select" id="design-compare-against">${otherSystems.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} · ${esc(s.status)}</option>`).join('')}</select></div>
    <div class="row"><button class="btn primary" id="design-compare-run">Compare tokens</button><span class="muted small">Current snapshot → selected snapshot</span></div>
    <div id="design-compare-result" role="region" aria-live="polite"></div>
    <div class="form-actions"><button class="btn" id="design-compare-close">Close</button></div>`);
  const run = async () => {
    const against = $('#design-compare-against')?.value; if (!against) return;
    const q = new URLSearchParams({ against }); if (state.projectId) q.set('projectId', state.projectId);
    try {
      const d = await api(`/api/v1/design/systems/${encodeURIComponent(systemId)}/tokens/diff?${q.toString()}`);
      const box = $('#design-compare-result'); if (box) box.innerHTML = designTokenDiffHtml(d);
    } catch (error) { toast(error.message); }
  };
  $('#design-compare-close').onclick = closeModal;
  $('#design-compare-run').onclick = run;
}
function openDesignSystemModal() {
  openModal(`<h2 id="v3-modal-title">New design system</h2><p>Project-scoped design direction. Protect proprietary licensed assets; do not publish them through the public repository.</p>
    <div class="form-row"><label for="ds-name">Name</label><input class="input" id="ds-name" placeholder="Shall Warm Neutral" maxlength="160" /></div>
    <div class="form-row"><label for="ds-desc">Description</label><input class="input" id="ds-desc" /></div>
    <div class="form-row"><label for="ds-direction">Design direction</label><textarea class="input" id="ds-direction" rows="2" placeholder="Warm neutral light theme, soft charcoal dark theme, accessible contrast, RTL/Arabic support"></textarea></div>
    <div class="form-actions"><button class="btn" id="ds-cancel">Cancel</button><button class="btn primary" id="ds-save">Create system</button></div>`);
  $('#ds-cancel').onclick = closeModal;
  $('#ds-save').onclick = async () => { try { await post('/api/v1/design/systems', { projectId: state.projectId, name: $('#ds-name').value.trim(), description: $('#ds-desc').value.trim() || null, direction: $('#ds-direction').value.trim() || null }); closeModal(); await loadDesign(); toast('Design system created.'); } catch (error) { toast(error.message); } };
  $('#ds-name').focus();
}
function openDesignTokenModal(systemId) {
  openModal(`<h2 id="v3-modal-title">Add design token</h2><p>Color tokens need both light and dark values for the checklist to pass.</p>
    <div class="row"><div class="form-row" style="flex:1;"><label for="dt-type">Token type</label><select class="select" id="dt-type">${DESIGN_TOKEN_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('')}</select></div><div class="form-row" style="flex:1;"><label for="dt-name">Name</label><input class="input" id="dt-name" placeholder="brand.primary" /></div></div>
    <div class="form-row"><label for="dt-value">Value (generic, optional for colors)</label><input class="input" id="dt-value" /></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="dt-light">Light value</label><input class="input" id="dt-light" /></div><div class="form-row" style="flex:1;"><label for="dt-dark">Dark value</label><input class="input" id="dt-dark" /></div></div>
    <div class="form-actions"><button class="btn" id="dt-cancel">Cancel</button><button class="btn primary" id="dt-save">Save token</button></div>`);
  $('#dt-cancel').onclick = closeModal;
  $('#dt-save').onclick = async () => { try { await post(`/api/v1/design/systems/${encodeURIComponent(systemId)}/tokens`, { tokenType: $('#dt-type').value, name: $('#dt-name').value.trim(), value: $('#dt-value').value.trim() || null, lightValue: $('#dt-light').value.trim() || null, darkValue: $('#dt-dark').value.trim() || null }); closeModal(); await loadDesign(); toast('Design token saved.'); } catch (error) { toast(error.message); } };
  $('#dt-name').focus();
}
function openDesignComponentModal(systemId) {
  openModal(`<h2 id="v3-modal-title">Add component</h2><p>Record accessibility and RTL notes; missing notes are explicitly flagged in review checks.</p>
    <div class="form-row"><label for="dc-name">Component name</label><input class="input" id="dc-name" placeholder="Button" /></div>
    <div class="form-row"><label for="dc-purpose">Purpose</label><input class="input" id="dc-purpose" /></div>
    <div class="form-row"><label for="dc-a11y">Accessibility notes</label><input class="input" id="dc-a11y" placeholder="Focus ring, contrast, touch target" /></div>
    <div class="form-row"><label for="dc-rtl">RTL notes</label><input class="input" id="dc-rtl" placeholder="Mirrored layout/interaction" /></div>
    <div class="form-row"><label for="dc-source">Source reference</label><input class="input" id="dc-source" placeholder="packages/design/Button.tsx" /></div>
    <div class="form-actions"><button class="btn" id="dc-cancel">Cancel</button><button class="btn primary" id="dc-save">Save component</button></div>`);
  $('#dc-cancel').onclick = closeModal;
  $('#dc-save').onclick = async () => { try { await post(`/api/v1/design/systems/${encodeURIComponent(systemId)}/components`, { name: $('#dc-name').value.trim(), purpose: $('#dc-purpose').value.trim() || null, accessibilityNotes: $('#dc-a11y').value.trim() || null, rtlNotes: $('#dc-rtl').value.trim() || null, sourceRef: $('#dc-source').value.trim() || null }); closeModal(); await loadDesign(); toast('Component saved.'); } catch (error) { toast(error.message); } };
  $('#dc-name').focus();
}
function openDesignAnnotationModal(systemId) {
  openModal(`<h2 id="v3-modal-title">Add visual annotation</h2><p>Attach natural-language feedback to a page, component or selector. No automatic source identification is claimed.</p>
    <div class="row"><div class="form-row" style="flex:1;"><label for="da-page">Page URL</label><input class="input" id="da-page" placeholder="http://127.0.0.1:…" /></div><div class="form-row" style="flex:1;"><label for="da-component">Component</label><input class="input" id="da-component" /></div><div class="form-row" style="flex:1;"><label for="da-selector">Selector (optional)</label><input class="input" id="da-selector" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="da-viewport">Viewport</label><input class="input" id="da-viewport" placeholder="390x844" /></div><div class="form-row" style="flex:1;"><label for="da-theme">Theme</label><select class="select" id="da-theme"><option value="light">light</option><option value="dark">dark</option><option value="system">system</option><option value="other">other</option></select></div><div class="form-row" style="flex:1;"><label for="da-language">Language</label><input class="input" id="da-language" value="en" /></div></div>
    <div class="form-row"><label for="da-comment">Annotation comment</label><textarea class="input" id="da-comment" rows="2" placeholder="Make this table more premium, reduce unnecessary borders, align numeric values…"></textarea></div>
    <div class="form-row"><label for="da-evidence">Evidence reference</label><input class="input" id="da-evidence" placeholder="Screenshot id/path" /></div>
    <div class="form-actions"><button class="btn" id="da-cancel">Cancel</button><button class="btn primary" id="da-save">Save annotation</button></div>`);
  $('#da-cancel').onclick = closeModal;
  $('#da-save').onclick = async () => { try { await post(`/api/v1/design/systems/${encodeURIComponent(systemId)}/annotations`, { pageUrl: $('#da-page').value.trim() || null, componentName: $('#da-component').value.trim() || null, selector: $('#da-selector').value.trim() || null, viewport: $('#da-viewport').value.trim() || null, theme: $('#da-theme').value, language: $('#da-language').value.trim() || 'en', comment: $('#da-comment').value.trim(), evidence: $('#da-evidence').value.trim() || null }); closeModal(); await loadDesign(); toast('Design annotation recorded.'); } catch (error) { toast(error.message); } };
  $('#da-comment').focus();
}

const PREVIEW_KINDS = ['browser','desktop','mobile_emulator','terminal','code_editor'];
async function loadPreviews() {
  const data = await api('/api/v1/previews' + projectQuery());
  const sessions = data.sessions || []; state.previews = sessions;
  const cards = sessions.length ? sessions.map((p) => `<div class="card" style="margin-bottom:10px;">
      <div class="row"><span class="status st-${p.status === 'active' ? 'in_progress' : p.status === 'owner_control' ? 'done' : p.status === 'paused' ? 'pending' : 'blocked'}">${esc(p.status)}</span><span class="badge neutral">${esc(p.previewKind)}</span><strong style="flex:1;">${esc(p.title)}</strong><span class="badge orange">control: ${esc(p.controlOwner)}</span></div>
      <div class="muted small" style="margin-top:5px;"><strong>Environment:</strong> ${esc(p.environment)} · <strong>Agent:</strong> ${esc(p.agentName || 'none')} · <strong>Classification:</strong> ${esc(p.dataClassification)}</div>
      <div class="muted small"><strong>Scope:</strong> ${esc(p.authorizedApplication || 'application unspecified')}${p.authorizedProfile ? ' · profile ' + esc(p.authorizedProfile) : ''}${p.authorizedDomains.length ? ' · domains ' + esc(p.authorizedDomains.join(', ')) : ''}${p.allowedOperations.length ? ' · ops ' + esc(p.allowedOperations.join(', ')) : ''}</div>
      ${p.currentOperation ? `<div class="muted small"><strong>Current operation/instruction:</strong> ${esc(p.currentOperation)}</div>` : ''}
      ${p.endedReason ? `<div class="muted small"><strong>Ended/revoked reason:</strong> ${esc(p.endedReason)}</div>` : ''}
      <div class="muted small"><strong>Current page:</strong> ${esc(p.currentUrl || 'not navigated')}</div>
      <div class="muted small">Last activity ${esc(fmtTime(p.lastActivityAt))} · history ${p.events?.length ?? 0} event(s) · captures ${p.captures?.length ?? 0}</div>
      ${(p.captures || []).length ? `<details style="margin-top:6px;"><summary class="small muted">Preview captures (${p.captures.length})</summary>${p.captures.map((c) => `<div class="small" style="margin-top:6px;"><a href="${esc(c.fileUrl)}" target="_blank" rel="noopener noreferrer">${esc(c.url)}</a> · ${esc(c.width)}×${esc(c.height)} · ${esc(c.bytes)} bytes · ${esc(fmtTime(c.capturedAt))}<div class="preview-capture-frame"><img src="${esc(c.fileUrl)}" alt="Preview screenshot of ${esc(c.url)}" loading="lazy" /><span class="sr-only">Visual markers are numbered in annotation order.</span>${(c.annotations || []).filter((a) => a.xPercent != null).map((a, ai) => `<span class="preview-annotation-marker ${a.status === 'resolved' ? 'resolved' : ''}" tabindex="0" role="note" style="left:${Math.min(97, Math.max(3, Number(a.xPercent)))}%;top:${Math.min(97, Math.max(3, Number(a.yPercent)))}%;" aria-label="Annotation ${ai + 1} at ${esc(a.xPercent)}%, ${esc(a.yPercent)}%: ${esc(a.comment)}" title="${esc(a.comment)}">${ai + 1}</span>`).join('')}</div>${(c.annotations || []).map((a) => `<div class="criterion" style="margin-top:4px;"><div class="criterion-main"><div class="criterion-title">${esc(a.comment)}</div><div class="criterion-evidence">${esc(a.severity)} · ${a.xPercent == null ? 'general note' : esc(a.xPercent) + '%, ' + esc(a.yPercent) + '%'} · ${esc(a.status)}</div></div>${a.actionItemId ? '<span class="badge neutral">action created</span>' : a.status === 'open' ? `<button class="btn small" data-preview-annotation-action="${esc(a.id)}">Create action…</button>` : ''}${!a.actionItemId ? `<button class="btn small ghost" data-preview-edit-annotation="${esc(a.id)}">Edit…</button><button class="btn small ghost" data-preview-delete-annotation="${esc(a.id)}">Delete…</button>` : ''}${a.status === 'open' ? `<button class="btn small ghost" data-preview-resolve-annotation="${esc(a.id)}">Resolve</button>` : ''}</div>`).join('')}<div class="row" style="margin-top:5px;"><button class="btn small" data-preview-annotate="${esc(c.id)}">Annotate…</button></div></div>`).join('')}</details>` : ''}
      ${(p.actions || []).length ? `<details style="margin-top:6px;"><summary class="small muted">Page actions (${p.actions.length})</summary>${p.actions.slice(0, 20).map((a) => `<div class="small" style="margin-top:4px;">${esc(a.actionType)} · ${esc(a.target)} → ${esc(a.finalUrl || '')} · ${esc(a.title || '')}${(a.blocked || []).length ? ' · blocked ' + a.blocked.length + ': ' + esc(a.blocked.slice(0, 3).join(', ')) : ''} · ${esc(fmtTime(a.createdAt))}</div>`).join('')}</details>` : ''}${(p.scriptRuns || []).length ? `<details style="margin-top:6px;"><summary class="small muted">Script runs (${p.scriptRuns.length})</summary>${p.scriptRuns.slice(0, 10).map((r) => `<div class="small" style="margin-top:4px;">${esc(r.status)} · ${r.steps.length} step(s) → ${esc(r.finalUrl || '—')} · ${esc(r.title || '')}${r.error ? ' · ' + esc(r.error) : ''}${(r.blocked || []).length ? ' · blocked ' + r.blocked.length + ': ' + esc(r.blocked.slice(0, 3).join(', ')) : ''} · ${esc(fmtTime(r.createdAt))}</div>`).join('')}</details>` : ''}
      <div class="row" style="margin-top:9px;">${p.status === 'active' ? `<button class="btn small primary" data-preview-action="takeover" data-preview-id="${esc(p.id)}">Take control</button><button class="btn small" data-preview-action="pause" data-preview-id="${esc(p.id)}">Pause</button>` : ''}${p.status === 'owner_control' ? `<button class="btn small primary" data-preview-action="return-control" data-preview-id="${esc(p.id)}">Return control</button><button class="btn small" data-preview-action="pause" data-preview-id="${esc(p.id)}">Pause</button>` : ''}${p.status === 'paused' ? `<button class="btn small primary" data-preview-action="resume" data-preview-id="${esc(p.id)}">Resume</button>` : ''}${['active','owner_control'].includes(p.status) ? `<button class="btn small" data-preview-instruction="${esc(p.id)}">Send instruction…</button>` : ''}${p.previewKind === 'browser' && ['active','owner_control'].includes(p.status) ? `<button class="btn small" data-preview-navigate="${esc(p.id)}">Navigate…</button>` : ''}${p.previewKind === 'browser' && ['active','owner_control'].includes(p.status) && p.currentUrl ? `<button class="btn small" data-preview-click="${esc(p.id)}">Click element…</button>` : ''}${p.previewKind === 'browser' && ['active','owner_control'].includes(p.status) ? `<button class="btn small" data-preview-run="${esc(p.id)}">Run steps…</button>` : ''}${p.previewKind === 'browser' && ['active','owner_control'].includes(p.status) ? `<button class="btn small" data-preview-capture="${esc(p.id)}">Capture screenshot…</button>` : ''}${['active','owner_control','paused'].includes(p.status) ? `<button class="btn small ghost" data-preview-action="end" data-preview-id="${esc(p.id)}">End</button>` : ''}${p.status !== 'revoked' ? `<button class="btn small ghost" data-preview-revoke="${esc(p.id)}">Revoke…</button>` : ''}</div>
    </div>`).join('') : '<div class="empty"><h3>No managed preview sessions</h3><p>Record an explicit authorized scope and control ownership before any managed browser/desktop interaction. This slice records control state; it does not stream a live browser or execute UI automation.</p></div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Managed Previews</h2><p>Explicit application/profile/domain scope, owner takeover, safe handover and append-only control history. Control state records only — no live stream or automation is claimed.</p></div><button class="btn primary" data-preview-new>＋ New preview session</button></div>${cards}</div>`;
}
function openPreviewNewModal() {
  openModal(`<h2 id="v3-modal-title">New managed preview session</h2><p>Record the authorized boundaries before interaction. Browser sessions require at least one authorized domain; desktop/mobile require an authorized application. No live stream is started.</p>
    <div class="form-row"><label for="pv-title">Title</label><input class="input" id="pv-title" placeholder="Synthetic onboarding preview" /></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="pv-kind">Preview kind</label><select class="select" id="pv-kind">${PREVIEW_KINDS.map((k) => `<option value="${k}">${k}</option>`).join('')}</select></div><div class="form-row" style="flex:1;"><label for="pv-env">Environment</label><input class="input" id="pv-env" value="synthetic-test" /></div><div class="form-row" style="flex:1;"><label for="pv-class">Data classification</label><select class="select" id="pv-class"><option value="project_confidential">project_confidential</option><option value="project_internal">project_internal</option><option value="local_only">local_only</option></select></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="pv-app">Authorized application (desktop/mobile)</label><input class="input" id="pv-app" /></div><div class="form-row" style="flex:1;"><label for="pv-profile">Authorized profile</label><input class="input" id="pv-profile" placeholder="isolated synthetic profile" /></div></div>
    <div class="form-row"><label for="pv-domains">Authorized domains (one per line, browser)</label><textarea class="input" id="pv-domains" rows="2" placeholder="synthetic.example.invalid"></textarea></div>
    <div class="form-row"><label for="pv-ops">Allowed operations (one per line)</label><textarea class="input" id="pv-ops" rows="2" placeholder="navigate&#10;read"></textarea></div>
    <div class="form-row"><label for="pv-agent">Agent name</label><input class="input" id="pv-agent" placeholder="agent-a" /></div>
    <div class="form-actions"><button class="btn" id="pv-cancel">Cancel</button><button class="btn primary" id="pv-save">Record session</button></div>`);
  $('#pv-cancel').onclick = closeModal;
  $('#pv-save').onclick = async () => {
    const lines = (id) => document.getElementById(id).value.split('\n').map((x) => x.trim()).filter(Boolean);
    try { await post('/api/v1/previews', { projectId: state.projectId, title: $('#pv-title').value.trim(), previewKind: $('#pv-kind').value, environment: $('#pv-env').value.trim() || 'synthetic', authorizedApplication: $('#pv-app').value.trim() || null, authorizedProfile: $('#pv-profile').value.trim() || null, authorizedDomains: lines('pv-domains'), allowedOperations: lines('pv-ops'), dataClassification: $('#pv-class').value, agentName: $('#pv-agent').value.trim() || null }); closeModal(); await loadPreviews(); toast('Preview session scope recorded.'); } catch (error) { toast(error.message); }
  };
  $('#pv-title').focus();
}
function openProactiveActionModal(actionId) {
  const ar = currentLocale() === 'ar'; const t = (en, arText) => (ar ? arText : en);
  openModal(`<h2 id="v3-modal-title">${t('Resolve linked action', 'حل الإجراء المرتبط')}</h2><p>${t("Record the owner's decision on the Action Required item linked to this Proactive finding. This does not change the underlying finding or code.", 'سجّل قرار المالك على عنصر الإجراءات المطلوبة المرتبط بهذه النتيجة الاستباقية. هذا لا يغيّر النتيجة الأصلية أو الكود.')}</p>
    <div class="form-row"><label for="paa-status">${t('Decision', 'القرار')}</label><select class="select" id="paa-status"><option value="resolved">${t('resolved', 'محلول')}</option><option value="rejected">${t('rejected', 'مرفوض')}</option><option value="deferred">${t('deferred', 'مؤجل')}</option><option value="expired">${t('expired', 'منتهي')}</option></select></div>
    <div class="form-row"><label for="paa-note">${t('Resolution note', 'ملاحظة الحل')}</label><textarea class="input" id="paa-note" rows="3"></textarea></div>
    <div class="form-actions"><button class="btn" id="paa-cancel">${t('Cancel', 'إلغاء')}</button><button class="btn primary" id="paa-save">${t('Save decision', 'حفظ القرار')}</button></div>`);
  $('#paa-cancel').onclick = closeModal;
  $('#paa-save').onclick = async () => {
    const status = $('#paa-status').value; const note = $('#paa-note').value.trim();
    if (!note) { toast(t('Resolution note is required.', 'ملاحظة الحل مطلوبة.')); return; }
    try { await post(`/api/v1/action-items/${encodeURIComponent(actionId)}/resolve`, { status, resolution: { decision: status, by: 'owner', note } }); closeModal(); await loadIntelligence(); toast(ar ? 'تم حفظ قرار الإجراء المرتبط.' : `Linked action ${status}.`); }
    catch (error) { toast(error.message); }
  };
  $('#paa-note').focus();
}

function openPreviewAnnotateModal(captureId, annotation = null) {
  openModal(`<h2 id="v3-modal-title">${annotation ? 'Edit preview annotation' : 'Annotate preview screenshot'}</h2><p>Add an explicit owner observation. Coordinates are percentages of the captured image; omit both for a general note. Coordinates do not modify the source page or automatically create backlog work.</p>
    <div class="row"><div class="form-row" style="flex:1;"><label for="pva-x">X % (optional)</label><input class="input" id="pva-x" type="number" min="0" max="100" step="0.1" /></div><div class="form-row" style="flex:1;"><label for="pva-y">Y % (optional)</label><input class="input" id="pva-y" type="number" min="0" max="100" step="0.1" /></div><div class="form-row" style="flex:1;"><label for="pva-severity">Severity</label><select class="select" id="pva-severity"><option value="low">low</option><option value="medium" selected>medium</option><option value="high">high</option></select></div></div>
    <div class="form-row"><label for="pva-comment">Annotation comment</label><textarea class="input" id="pva-comment" rows="3" placeholder="What should change in this visual state?"></textarea></div>
    <div class="form-actions"><button class="btn" id="pva-cancel">Cancel</button><button class="btn primary" id="pva-save">Save annotation</button></div>`);
  $('#pva-cancel').onclick = closeModal;
  if (annotation) {
    $('#pva-x').value = annotation.xPercent ?? ''; $('#pva-y').value = annotation.yPercent ?? '';
    $('#pva-comment').value = annotation.comment; $('#pva-severity').value = annotation.severity;
  }
  $('#pva-save').onclick = async () => {
    const x = $('#pva-x').value.trim(); const y = $('#pva-y').value.trim();
    try {
      const payload = { projectId: state.projectId, xPercent: x === '' ? null : Number(x), yPercent: y === '' ? null : Number(y), comment: $('#pva-comment').value.trim(), severity: $('#pva-severity').value };
      if (annotation) await patch(`/api/v1/previews/annotations/${encodeURIComponent(annotation.id)}`, payload);
      else await post(`/api/v1/previews/captures/${encodeURIComponent(captureId)}/annotations`, payload);
      closeModal(); await loadPreviews(); toast(annotation ? 'Preview annotation updated.' : 'Preview annotation saved.');
    } catch (error) { toast(error.message); }
  };
  $('#pva-comment').focus();
}
function openPreviewCaptureModal(sessionId) {
  const s = (state.previews || []).find((x) => x.id === sessionId);
  if (!s) { toast('Preview session not found; reload this view.'); return; }
  const domain = s.authorizedDomains?.[0] || '';
  const scheme = ['127.0.0.1','localhost','::1'].includes(domain) ? 'http' : 'https';
  const defaultUrl = s.currentUrl || (domain && domain === location.hostname ? `${location.origin}/` : `${scheme}://${domain}/`);
  openModal(`<h2 id="v3-modal-title">Capture preview screenshot</h2><p>Owner-triggered one-shot Chrome capture. The URL host must match this session's authorized domains (${esc(s.authorizedDomains.join(', ') || 'none')}). No live stream or page interaction is performed.</p>
    <div class="form-row"><label for="pvc-url">Authorized preview URL</label><input class="input" id="pvc-url" value="${esc(defaultUrl)}" /></div>
    <div class="form-row"><label for="pvc-preset">Viewport preset</label><select class="select" id="pvc-preset"><option value="1280x900">Desktop · 1280×900</option><option value="390x844">Mobile · 390×844</option><option value="820x1180">Tablet · 820×1180</option><option value="custom">Custom</option></select></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="pvc-width">Width px (320–3840)</label><input class="input" id="pvc-width" type="number" min="320" max="3840" value="1280" /></div><div class="form-row" style="flex:1;"><label for="pvc-height">Height px (320–2160)</label><input class="input" id="pvc-height" type="number" min="320" max="2160" value="900" /></div></div>
    <div class="form-actions"><button class="btn" id="pvc-cancel">Cancel</button><button class="btn primary" id="pvc-save">Capture screenshot</button></div>`);
  $('#pvc-cancel').onclick = closeModal;
  $('#pvc-preset').onchange = () => {
    const value = $('#pvc-preset').value; if (value === 'custom') return;
    const [w, h] = value.split('x'); $('#pvc-width').value = w; $('#pvc-height').value = h;
  };
  $('#pvc-save').onclick = async () => {
    try {
      const cap = await post(`/api/v1/previews/${encodeURIComponent(sessionId)}/capture`, { url: $('#pvc-url').value.trim(), width: Number($('#pvc-width').value), height: Number($('#pvc-height').value) });
      closeModal(); await loadPreviews(); toast(`Screenshot captured (${cap.bytes} bytes).`);
    } catch (error) { toast(error.message); }
  };
  $('#pvc-url').focus();
}

function openPreviewRunModal(sessionId) {
  const s = (state.previews || []).find((x) => x.id === sessionId);
  if (!s) { toast('Preview session not found; reload this view.'); return; }
  const domain = s.authorizedDomains?.[0] || '';
  const scheme = ['127.0.0.1','localhost','::1'].includes(domain) ? 'http' : 'https';
  const defaultUrl = domain === location.hostname ? `${location.origin}/` : `${scheme}://${domain}/`;
  const example = s.currentUrl ? [{ type: 'click', selector: 'h1' }] : [{ type: 'navigate', url: defaultUrl }];
  openModal(`<h2 id="v3-modal-title">Run preview steps</h2><p>Owner-triggered actions in one isolated headless Chrome profile. Allowed steps: navigate {url}, click {selector}, fill {selector,value}, wait {ms}; 1–12 steps; URL hosts must be authorized; bounded 30s timeout. This is not a persistent agent or live stream.</p>
    <div class="form-row"><label for="prun-steps">Steps (JSON array)</label><textarea class="input" id="prun-steps" rows="8" style="font-family:ui-monospace,monospace;font-size:12px;">${esc(JSON.stringify(example, null, 2))}</textarea></div>
    <div class="form-actions"><button class="btn" id="prun-cancel">Cancel</button><button class="btn primary" id="prun-save">Run steps</button></div>`);
  $('#prun-cancel').onclick = closeModal;
  $('#prun-save').onclick = async () => {
    let steps; try { steps = JSON.parse($('#prun-steps').value); } catch { toast('Steps must be valid JSON.'); return; }
    try { const run = await post(`/api/v1/previews/${encodeURIComponent(sessionId)}/run`, { steps, actor: 'owner' }); closeModal(); await loadPreviews(); toast(`Preview steps completed (${run.steps.length}).`); }
    catch (error) { toast(error.message); }
  };
  $('#prun-steps').focus();
}

function computeTokenMap() { try { return JSON.parse(localStorage.getItem('shall.v3.computeTokens') || '{}') || {}; } catch { return {}; } }
function saveComputeToken(nodeId, token) { const map = computeTokenMap(); if (token) map[nodeId] = token; else delete map[nodeId]; localStorage.setItem('shall.v3.computeTokens', JSON.stringify(map)); }
function computeAuthHeaders(nodeId) { const token = computeTokenMap()[nodeId]; return token ? { 'x-compute-worker-token': token } : {}; }
function postCompute(path, body, nodeId) { return api(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: computeAuthHeaders(nodeId) }); }
function showComputeTokenModal(nodeId, token) {
  openModal(`<h2 id="v3-modal-title">Worker token (shown once)</h2><p>Store this token now. It authenticates worker heartbeat, lease acquire/renew/release for node <code>${esc(nodeId)}</code>. The runtime stores only its hash; this browser keeps it in local storage for its own UI actions.</p>
    <div class="form-row"><label for="ct-token">Worker token</label><textarea class="input" id="ct-token" rows="2" readonly style="font-family:ui-monospace,monospace;font-size:12px;">${esc(token)}</textarea></div>
    <div class="form-actions"><button class="btn" id="ct-close">Close</button><button class="btn primary" id="ct-copy">Copy token</button></div>`);
  $('#ct-close').onclick = closeModal;
  $('#ct-copy').onclick = async () => { try { await navigator.clipboard.writeText(token); toast('Worker token copied.'); } catch { toast('Copy failed; select the token text manually.'); } };
}
async function openComputeReceipt(leaseId) {
  try {
    const [c, r] = await Promise.all([api(`/api/v1/compute/leases/${encodeURIComponent(leaseId)}/claim`), api(`/api/v1/compute/leases/${encodeURIComponent(leaseId)}/receipt`)]);
    const claim = c.claim; const receipt = r.receipt;
    openModal(`<h2 id="v3-modal-title">Lease claim & receipt — ${esc(leaseId)}</h2>
      <p>Worker-reported only: Shall records the claim and execution receipt; it does not execute or independently verify the work.</p>
      <div class="section-heading muted small">Claim</div>
      <pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:24vh;overflow:auto;">${claim ? esc(JSON.stringify(claim, null, 2)) : 'Not claimed yet.'}</pre>
      <div class="section-heading muted small" style="margin-top:8px;">Receipt</div>
      <pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:9px;max-height:28vh;overflow:auto;">${receipt ? esc(JSON.stringify(receipt, null, 2)) : 'No worker receipt yet.'}</pre>
      <div class="form-actions"><button class="btn" id="compute-receipt-close">Close</button></div>`);
    $('#compute-receipt-close').onclick = closeModal;
  } catch (error) { toast(error.message); }
}
async function loadCompute() {
  const [nData, lData, summary, rData] = await Promise.all([api('/api/v1/compute/nodes'), api('/api/v1/compute/leases' + projectQuery()), api('/api/v1/compute/summary'), api('/api/v1/compute/receipts' + projectQuery())]);
  const nodes = nData.nodes || []; const leases = lData.leases || []; const receipts = rData.receipts || []; state.computeNodes = nodes; state.computeLeases = leases; state.computeReceipts = receipts;
  const nodeCards = nodes.length ? nodes.map((n) => `<div class="card" style="margin-bottom:8px;"><div class="row"><span class="status st-${n.status === 'enrolled' ? 'done' : n.status === 'paused' ? 'pending' : 'blocked'}">${esc(n.status)}</span><strong style="flex:1;">${esc(n.name)}</strong><span class="badge ${n.networkHealth === 'online' ? 'green' : n.networkHealth === 'offline' ? 'red' : 'orange'}">${esc(n.networkHealth)}</span></div><div class="muted small" style="margin-top:4px;">${esc(n.os)} · ${esc(n.arch)} · ${esc(n.cpuCores ?? '—')} cores · ${esc(n.memoryGb ?? '—')} GB memory${n.gpu ? ' · ' + esc(n.gpu) : ''} · storage ${esc(n.availableStorageGb ?? '—')} GB</div><div class="muted small">Runtimes: ${esc((n.localRuntimes || []).join(', ') || 'none')} · models: ${esc((n.installedModels || []).join(', ') || 'none')} · tools: ${esc((n.supportedTools || []).join(', ') || 'none')}</div><div class="muted small">Classifications: ${esc((n.supportedClassifications || []).join(', ') || 'none')} · max leases ${esc(n.maxConcurrentLeases)} · heartbeat ${esc(fmtTime(n.lastHeartbeatAt))}</div><div class="muted small">Worker auth: ${n.workerAuthConfigured ? 'token configured' : 'legacy (no token)'}${n.workerTokenIssuedAt ? ' · issued ' + esc(fmtTime(n.workerTokenIssuedAt)) : ''}</div><div class="row" style="margin-top:6px;">${n.status !== 'revoked' ? `<button class="btn small" data-compute-heartbeat="${esc(n.id)}">Heartbeat online</button>` : ''}${n.status !== 'revoked' ? `<button class="btn small ghost" data-compute-rotate="${esc(n.id)}">Rotate token…</button>` : ''}${n.status === 'enrolled' ? `<button class="btn small ghost" data-compute-status="paused" data-compute-node="${esc(n.id)}">Pause node</button>` : n.status === 'paused' ? `<button class="btn small ghost" data-compute-status="enrolled" data-compute-node="${esc(n.id)}">Resume node</button>` : ''}${n.status !== 'revoked' ? `<button class="btn small ghost" data-compute-status="revoked" data-compute-node="${esc(n.id)}">Revoke…</button>` : ''}</div></div>`).join('') : '<div class="empty"><p>No compute nodes registered. Remote-control devices are intentionally separate from worker nodes.</p></div>';
  const receiptCards = receipts.length ? receipts.slice(0, 20).map((r) => `<div class="card" style="margin-bottom:7px;"><div class="row"><span class="status st-${r.outcome === 'succeeded' ? 'done' : r.outcome === 'failed' ? 'blocked' : 'pending'}">${esc(r.outcome)}</span><strong style="flex:1;">${esc(r.taskRef || r.leaseId)}</strong><span class="muted small">${esc(r.workerId || '')}</span></div><div class="muted small" style="margin-top:4px;">${esc(r.summary)}</div><div class="muted small">lease ${esc(r.leaseId)} · recorded ${esc(fmtTime(r.recordedAt))} · worker-reported only</div></div>`).join('') : '<div class="muted small">No worker receipts in this project yet.</div>';
  const leaseCards = leases.length ? leases.map((l) => `<div class="card" style="margin-bottom:7px;"><div class="row"><span class="status st-${l.status === 'active' ? 'in_progress' : l.status === 'completed' ? 'done' : l.status === 'expired' ? 'blocked' : 'pending'}">${esc(l.status)}</span><strong style="flex:1;">${esc(l.taskRef)}</strong><span class="muted small">${esc(l.workerId)}</span></div><div class="muted small" style="margin-top:4px;">node ${esc(l.nodeId)} · project ${esc(l.projectId)} · classification ${esc(l.classification)} · expires ${esc(fmtTime(l.leaseExpiresAt))}</div>${l.status === 'active' ? `<div class="row" style="margin-top:5px;"><button class="btn small" data-compute-renew="${esc(l.id)}">Renew lease</button><button class="btn small ghost" data-compute-release="${esc(l.id)}">Release</button></div>` : ''}<div class="row" style="margin-top:5px;"><button class="btn small ghost" data-compute-receipt="${esc(l.id)}">Claim & receipt</button></div></div>`).join('') : '<div class="muted small">No leases in this project.</div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Compute Network</h2><p>Authorized engineering worker nodes with capability metadata, heartbeats and expiring leases. Separate from remote-control devices; one host coordinator; no task execution is started by a lease record.</p></div><div class="row"><button class="btn" data-compute-recover>Recover expired</button><button class="btn" data-compute-lease-new>＋ Acquire lease</button><button class="btn primary" data-compute-node-new>＋ Register node</button></div></div>
    <div class="filters"><span class="chip active">Nodes <span class="n">${summary.nodes}</span></span><span class="chip">Active leases <span class="n">${summary.activeLeases}</span></span><span class="chip">Expired <span class="n">${summary.byLeaseStatus?.expired ?? 0}</span></span></div>
    <div class="muted small" style="margin:5px 0 9px;">${esc(summary.note)}</div>
    <div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));"><div><div class="section-heading muted small">Worker nodes</div>${nodeCards}</div><div><div class="section-heading muted small">Work leases</div>${leaseCards}</div></div><div class="section-heading muted small" style="margin-top:12px;">Recent worker receipts</div><div class="muted small" style="margin-bottom:6px;">Receipts are worker-reported evidence summaries; this page does not independently execute or verify the work.</div>${receiptCards}</div>`;
}
function openComputeNodeModal() {
  openModal(`<h2 id="v3-modal-title">Register compute node</h2><p>Register an authorized engineering worker. This is separate from mobile remote-control devices and does not install software or transfer repositories.</p>
    <div class="row"><div class="form-row" style="flex:1;"><label for="cn-name">Name</label><input class="input" id="cn-name" placeholder="MacBook Pro" /></div><div class="form-row" style="flex:1;"><label for="cn-os">OS</label><input class="input" id="cn-os" value="macOS" /></div><div class="form-row" style="flex:1;"><label for="cn-arch">Architecture</label><input class="input" id="cn-arch" value="arm64" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="cn-cpu">CPU cores</label><input class="input" id="cn-cpu" type="number" min="1" /></div><div class="form-row" style="flex:1;"><label for="cn-mem">Memory GB</label><input class="input" id="cn-mem" type="number" step="any" min="0" /></div><div class="form-row" style="flex:1;"><label for="cn-storage">Available storage GB</label><input class="input" id="cn-storage" type="number" step="any" min="0" /></div></div>
    <div class="form-row"><label for="cn-gpu">GPU</label><input class="input" id="cn-gpu" placeholder="Apple Silicon GPU" /></div>
    <div class="form-row"><label for="cn-runtimes">Local runtimes (one per line)</label><textarea class="input" id="cn-runtimes" rows="2"></textarea></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="cn-models">Installed models (one per line)</label><textarea class="input" id="cn-models" rows="2"></textarea></div><div class="form-row" style="flex:1;"><label for="cn-tools">Supported tools (one per line)</label><textarea class="input" id="cn-tools" rows="2"></textarea></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="cn-classes">Supported classifications (one per line)</label><textarea class="input" id="cn-classes" rows="2">project_internal</textarea></div><div class="form-row" style="flex:1;"><label for="cn-max">Max concurrent leases</label><input class="input" id="cn-max" type="number" min="1" max="32" value="1" /></div></div>
    <div class="form-actions"><button class="btn" id="cn-cancel">Cancel</button><button class="btn primary" id="cn-save">Register node</button></div>`);
  $('#cn-cancel').onclick = closeModal;
  $('#cn-save').onclick = async () => { const lines = (id) => document.getElementById(id).value.split('\n').map((x) => x.trim()).filter(Boolean); try { const created = await post('/api/v1/compute/nodes', { name: $('#cn-name').value.trim(), os: $('#cn-os').value.trim(), arch: $('#cn-arch').value.trim(), cpuCores: $('#cn-cpu').value ? Number($('#cn-cpu').value) : null, memoryGb: $('#cn-mem').value ? Number($('#cn-mem').value) : null, availableStorageGb: $('#cn-storage').value ? Number($('#cn-storage').value) : null, gpu: $('#cn-gpu').value.trim() || null, localRuntimes: lines('cn-runtimes'), installedModels: lines('cn-models'), supportedTools: lines('cn-tools'), supportedClassifications: lines('cn-classes'), maxConcurrentLeases: Number($('#cn-max').value || 1) }); if (created.workerToken) saveComputeToken(created.id, created.workerToken); closeModal(); await loadCompute(); if (created.workerToken) showComputeTokenModal(created.id, created.workerToken); toast('Compute node registered; worker token saved in this browser.'); } catch (error) { toast(error.message); } };
  $('#cn-name').focus();
}
function openComputeLeaseModal() {
  const nodes = (state.computeNodes || []).filter((n) => n.status === 'enrolled');
  if (!nodes.length) { toast('Register or resume an enrolled compute node first.'); return; }
  openModal(`<h2 id="v3-modal-title">Acquire work lease</h2><p>Leases expire and are owned by one worker. This records ownership only; it does not start execution.</p>
    <div class="form-row"><label for="cl-node">Node</label><select class="select" id="cl-node">${nodes.map((n) => `<option value="${esc(n.id)}">${esc(n.name)} · ${esc(n.networkHealth)}</option>`).join('')}</select></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="cl-worker">Worker id</label><input class="input" id="cl-worker" placeholder="worker-1" /></div><div class="form-row" style="flex:1;"><label for="cl-task">Task reference</label><input class="input" id="cl-task" placeholder="prompt/task reference" /></div></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="cl-class">Classification</label><input class="input" id="cl-class" value="project_internal" /></div><div class="form-row" style="flex:1;"><label for="cl-ttl">TTL seconds</label><input class="input" id="cl-ttl" type="number" min="1" max="86400" value="900" /></div></div>
    <div class="form-actions"><button class="btn" id="cl-cancel">Cancel</button><button class="btn primary" id="cl-save">Acquire lease</button></div>`);
  $('#cl-cancel').onclick = closeModal;
  $('#cl-save').onclick = async () => { try { const nodeId = $('#cl-node').value; await postCompute('/api/v1/compute/leases', { nodeId, projectId: state.projectId, workerId: $('#cl-worker').value.trim(), taskRef: $('#cl-task').value.trim(), classification: $('#cl-class').value.trim(), ttlSeconds: Number($('#cl-ttl').value || 900) }, nodeId); closeModal(); await loadCompute(); toast('Work lease acquired.'); } catch (error) { toast(error.message); } };
  $('#cl-worker').focus();
}

const COMMERCIAL_FEATURES = ['adaptive_workspace','proactive_intelligence','missions','reality_engine','autopilot','session_handoff','personal_memory','smart_specs','context_graph','challenger','startup_templates','model_evolution','operational_trust','variants','synthetic_journeys','outcome_economics','product_intelligence','design_studio','managed_previews','compute_network','team_collaboration','self_hosted_deployment'];
async function loadCommercial() {
  const o = await api('/api/v1/commercial/overview'); state.commercialOverview = o;
  const plan = o.plan;
  const planCard = plan ? `<div class="card"><div class="row"><span class="status st-${plan.status === 'active' ? 'done' : 'pending'}">${esc(plan.status)}</span><strong style="flex:1;">${esc(plan.editionName)}</strong><span class="badge neutral">${esc(plan.licenseModel)}</span></div><div class="muted small" style="margin-top:4px;">Plan key ${esc(plan.editionKey)} · seat limit ${esc(plan.seatLimit ?? 'unlimited')} · assigned by ${esc(plan.assignedBy)} ${plan.assignedAt ? 'at ' + esc(fmtTime(plan.assignedAt)) : ''}${plan.note ? ' · ' + esc(plan.note) : ''}</div></div>` : '<div class="empty"><h3>No plan assigned</h3><p>Create an edition and assign a plan to evaluate entitlement defaults. No payment or license key is processed.</p></div>';
  const editions = (o.editionsList || []).map((e) => `<div class="card" style="margin-bottom:6px;"><div class="row"><strong style="flex:1;">${esc(e.name)}</strong><span class="badge neutral">${esc(e.key)}</span></div><div class="muted small">${esc(e.description || 'No description')} · ${esc(e.licenseModel)} · seats ${esc(e.seatLimit ?? 'unlimited')} · ${e.includedFeatures.length} feature(s)</div></div>`).join('') || '<div class="muted small">No editions created.</div>';
  const features = (o.features || []).map((f) => {
    const ov = (o.overrides || []).find((x) => x.featureKey === f.featureKey);
    return `<div class="criterion" style="margin-bottom:4px;"><div class="criterion-main"><div class="criterion-title">${esc(f.featureKey)}</div><div class="criterion-evidence">${esc(f.source)}${f.limitValue != null ? ' · limit ' + esc(f.limitValue) : ''}${f.overrideExpiresAt ? ' · expires ' + esc(fmtTime(f.overrideExpiresAt)) : ''}</div></div><span class="badge ${f.allowed ? 'green' : 'neutral'}">${f.allowed ? 'allowed' : 'not included'}</span>${ov ? `<button class="btn small" data-commercial-clear="${esc(f.featureKey)}">Clear override</button>` : ''}</div>`;
  }).join('');
  const events = (o.events || []).slice(-30).reverse().map((e) => `<div class="muted small" style="margin-bottom:3px;">${esc(fmtTime(e.createdAt))} · ${esc(e.type)} · ${esc(e.actor)}</div>`).join('') || '<div class="muted small">No commercial events yet.</div>';
  $('#v3-view').innerHTML = `<div class="view-inner wide"><div class="view-title-row"><div><h2>Commercial Readiness</h2><p>Edition templates, plan assignment and feature entitlement bookkeeping. No payment/invoice/tax processing, license-key enforcement or global endpoint gating.</p></div><div class="row"><button class="btn" data-commercial-edition-new>＋ Edition</button><button class="btn" data-commercial-plan-assign>Assign plan</button><button class="btn primary" data-commercial-override-new>＋ Override</button></div></div>
    <div class="muted small" style="margin:5px 0 9px;">${esc(o.note)}</div>
    <div class="setting-grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));"><div><div class="section-heading muted small">Current plan</div>${planCard}<div class="section-heading muted small" style="margin-top:9px;">Editions (${o.editions})</div>${editions}</div><div><div class="section-heading muted small">Feature entitlements (${o.features.length})</div>${features}</div><div><div class="section-heading muted small">Commercial events</div>${events}</div></div></div>`;
}
function openCommercialEditionModal() {
  openModal(`<h2 id="v3-modal-title">Create edition</h2><p>Define included features and limits for this tenant. Templates are available in the API; this records configuration, not a purchased plan.</p>
    <div class="row"><div class="form-row" style="flex:1;"><label for="cme-key">Edition key</label><input class="input" id="cme-key" placeholder="founder-synthetic" /></div><div class="form-row" style="flex:1;"><label for="cme-name">Name</label><input class="input" id="cme-name" /></div></div>
    <div class="form-row"><label for="cme-desc">Description</label><input class="input" id="cme-desc" /></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="cme-license">License model</label><select class="select" id="cme-license"><option value="subscription">subscription</option><option value="free">free</option><option value="one_time">one_time</option><option value="self_hosted">self_hosted</option><option value="internal">internal</option></select></div><div class="form-row" style="flex:1;"><label for="cme-seats">Seat limit (blank = unlimited)</label><input class="input" id="cme-seats" type="number" min="1" /></div></div>
    <div class="form-row"><label>Included features</label><div style="max-height:160px;overflow:auto;border:1px solid var(--border);border-radius:8px;padding:6px;">${COMMERCIAL_FEATURES.map((k) => `<label class="muted small" style="display:inline-block;width:48%;"><input type="checkbox" class="cme-feature" value="${k}" ${['adaptive_workspace','missions'].includes(k) ? 'checked' : ''}> ${esc(k)}</label>`).join('')}</div></div>
    <div class="form-actions"><button class="btn" id="cme-cancel">Cancel</button><button class="btn primary" id="cme-save">Create edition</button></div>`);
  $('#cme-cancel').onclick = closeModal;
  $('#cme-save').onclick = async () => { const includedFeatures = [...document.querySelectorAll('.cme-feature:checked')].map((el) => el.value); const seats = $('#cme-seats').value.trim(); try { await post('/api/v1/commercial/editions', { key: $('#cme-key').value.trim(), name: $('#cme-name').value.trim(), description: $('#cme-desc').value.trim() || null, licenseModel: $('#cme-license').value, seatLimit: seats === '' ? null : Number(seats), includedFeatures }); closeModal(); await loadCommercial(); toast('Edition created.'); } catch (error) { toast(error.message); } };
  $('#cme-key').focus();
}
function openCommercialPlanModal() {
  const editions = state.commercialOverview?.editionsList || []; if (!editions.length) { toast('Create an edition first.'); return; }
  openModal(`<h2 id="v3-modal-title">Assign plan</h2><p>Assign one edition to this tenant. This changes entitlement defaults immediately; no payment is processed.</p>
    <div class="form-row"><label for="cmp-edition">Edition</label><select class="select" id="cmp-edition">${editions.map((e) => `<option value="${esc(e.id)}">${esc(e.name)} · ${esc(e.key)} · ${e.includedFeatures.length} features</option>`).join('')}</select></div>
    <div class="form-row"><label for="cmp-note">Assignment note</label><input class="input" id="cmp-note" placeholder="Synthetic plan evaluation" /></div>
    <div class="form-actions"><button class="btn" id="cmp-cancel">Cancel</button><button class="btn primary" id="cmp-save">Assign plan</button></div>`);
  $('#cmp-cancel').onclick = closeModal;
  $('#cmp-save').onclick = async () => { try { await post('/api/v1/commercial/plan', { editionId: $('#cmp-edition').value, note: $('#cmp-note').value.trim() || null }); closeModal(); await loadCommercial(); toast('Plan assigned.'); } catch (error) { toast(error.message); } };
}
function openCommercialOverrideModal() {
  openModal(`<h2 id="v3-modal-title">Set feature override</h2><p>Overrides apply to one feature for this tenant. Expired overrides are ignored; clearing restores edition defaults.</p>
    <div class="form-row"><label for="cmo-feature">Feature</label><select class="select" id="cmo-feature">${COMMERCIAL_FEATURES.map((k) => `<option value="${k}">${k}</option>`).join('')}</select></div>
    <div class="row"><div class="form-row" style="flex:1;"><label for="cmo-enabled">Enabled</label><select class="select" id="cmo-enabled"><option value="true">true</option><option value="false">false</option></select></div><div class="form-row" style="flex:1;"><label for="cmo-limit">Limit value (optional)</label><input class="input" id="cmo-limit" type="number" min="0" /></div><div class="form-row" style="flex:1;"><label for="cmo-source">Source</label><select class="select" id="cmo-source"><option value="manual_override">manual_override</option><option value="trial">trial</option><option value="contract">contract</option></select></div></div>
    <div class="form-row"><label for="cmo-expiry">Expires at (optional ISO)</label><input class="input" id="cmo-expiry" placeholder="2026-12-31T00:00:00Z" /></div>
    <div class="form-actions"><button class="btn" id="cmo-cancel">Cancel</button><button class="btn primary" id="cmo-save">Save override</button></div>`);
  $('#cmo-cancel').onclick = closeModal;
  $('#cmo-save').onclick = async () => { const lim = $('#cmo-limit').value.trim(); try { await post('/api/v1/commercial/overrides', { featureKey: $('#cmo-feature').value, enabled: $('#cmo-enabled').value === 'true', limitValue: lim === '' ? null : Number(lim), source: $('#cmo-source').value, expiresAt: $('#cmo-expiry').value.trim() || null }); closeModal(); await loadCommercial(); toast('Feature override saved.'); } catch (error) { toast(error.message); } };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
// V6.5 §8 Settings search — one plain text input filters the existing settings
// cards by English or Arabic title/keywords. Cards are never removed: matches
// get the `hidden` attribute, so clearing (button or Escape) restores all.
let settingsSearchQuery = '';

const SETTINGS_SEARCH_SECTIONS = Object.freeze([
  {
    id: 'updates', titleEn: 'Updates & Versions', titleAr: 'التحديثات والإصدارات',
    keywordsEn: 'update updates versions version channel channels stable beta development preview rollback install release upgrade active tasks',
    keywordsAr: 'تحديث تحديثات إصدار إصدارات قناة قنوات مستقرة تجريبية تطوير معاينة تراجع تثبيت ترقية المهام النشطة',
  },
  {
    id: 'account', titleEn: 'Account & Login', titleAr: 'الحساب وتسجيل الدخول',
    keywordsEn: 'account login sign in out signout google identity sessions devices session lock auto-lock reauthenticate switch add email',
    keywordsAr: 'حساب الحساب تسجيل الدخول الخروج جوجل الهوية الجلسات الأجهزة جلسة قفل تلقائي إعادة المصادقة تبديل إضافة البريد',
  },
  {
    id: 'appearance', titleEn: 'Appearance', titleAr: 'المظهر',
    keywordsEn: 'appearance theme themes color light dark midnight high contrast system warm refined logo motion animation animate reduce',
    keywordsAr: 'مظهر المظهر سمة السمات لون فاتح داكن منتصف الليل تباين عال نظام دافئ حركة الشعار حركة رسوم متحركة تقليل',
  },
  {
    id: 'language', titleEn: 'Language & direction', titleAr: 'اللغة والاتجاه',
    keywordsEn: 'language direction locale english arabic rtl ltr',
    keywordsAr: 'لغة اللغة اتجاه الاتجاه عربية العربية إنجليزية الإنجليزية',
  },
  {
    id: 'trust', titleEn: 'Operational trust', titleAr: 'الثقة التشغيلية',
    keywordsEn: 'operational trust diagnose shall live checks database integrity migrations backup freshness stale leases qa findings owner actions',
    keywordsAr: 'الثقة التشغيلية تشخيص فحوصات قاعدة البيانات سلامة الترحيلات النسخ الاحتياطية نضارة العقود القديمة نتائج الجودة إجراءات المالك',
  },
  {
    id: 'diagnostics', titleEn: 'Runtime diagnostics', titleAr: 'تشخيصات التشغيل',
    keywordsEn: 'runtime diagnostics port ownership endpoint identity database readiness startup login crash recovery bundle untested',
    keywordsAr: 'تشخيصات التشغيل منفذ المنفذ نقطة النهاية هوية قاعدة البيانات الجاهزية بدء التشغيل سجل الأعطال',
  },
  {
    id: 'experience-mode', titleEn: 'Experience mode', titleAr: 'وضع التجربة',
    keywordsEn: 'experience mode simple professional command center',
    keywordsAr: 'وضع التجربة تجربة بسيط احترافي مركز القيادة',
  },
  {
    id: 'workspace', titleEn: 'Workspace', titleAr: 'مساحة العمل',
    keywordsEn: 'workspace projects project classic dashboard providers devices active',
    keywordsAr: 'مساحة العمل المشاريع المشروع لوحة التحكم الكلاسيكية المزودون الأجهزة النشط',
  },
  {
    id: 'privacy', titleEn: 'Data & privacy', titleAr: 'البيانات والخصوصية',
    keywordsEn: 'data privacy sqlite export backup remote access public ports cost governance',
    keywordsAr: 'البيانات الخصوصية تصدير النسخ الاحتياطي الوصول عن بعد المنافذ التكلفة الحوكمة',
  },
  {
    id: 'permissions', titleEn: 'Permissions', titleAr: 'الأذونات',
    keywordsEn: 'permissions permission auto manual full admin grant revoke access audit expiring',
    keywordsAr: 'الأذونات أذونات تلقائي يدوي مشرف كامل منحة إلغاء الوصول التدقيق',
  },
  {
    id: 'local-models', titleEn: 'Local models', titleAr: 'النماذج المحلية',
    keywordsEn: 'local models model ollama sync catalog download spending limits',
    keywordsAr: 'النماذج المحلية نموذج مزامنة كتالوج تنزيل الإنفاق',
  },
  {
    id: 'install', titleEn: 'Install Shall', titleAr: 'تثبيت Shall',
    keywordsEn: 'install app pwa standalone offline shell browser prompt',
    keywordsAr: 'تثبيت تطبيق مستقل دون اتصال المتصفح',
  },
  {
    id: 'owner-report', titleEn: 'Owner report', titleAr: 'تقرير المالك',
    keywordsEn: 'owner report print print-ready branded snapshot pdf',
    keywordsAr: 'تقرير المالك طباعة ملف pdf لقطة',
  },
  {
    id: 'build', titleEn: 'This build', titleAr: 'هذه النسخة',
    keywordsEn: 'this build version reload workspace runtime local-first',
    keywordsAr: 'هذه النسخة البناء الإصدار إعادة تحميل مساحة العمل',
  },
  {
    id: 'mode-guide', titleEn: 'Mode & permission guide', titleAr: 'دليل الأوضاع والأذونات',
    keywordsEn: 'mode permission guide ask think plan execute review research discuss autonomous',
    keywordsAr: 'دليل الأوضاع الأذونات وضع إذن اسأل فكر خطط نفذ راجع ابحث ناقش مستقل',
  },
]);

function normalizeSettingsSearchText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u064B-\u065F\u0670]/g, '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201C\u201D]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function settingsSearchTokens(value) {
  const normalized = normalizeSettingsSearchText(value);
  return normalized ? normalized.split(' ').filter(Boolean) : [];
}

/** All-token AND match across both language titles and keyword lists. */
function filterSettingsSections(query = settingsSearchQuery) {
  const raw = String(query ?? '');
  const tokens = settingsSearchTokens(raw);
  const total = SETTINGS_SEARCH_SECTIONS.length;
  if (!tokens.length) return { query: raw.trim(), active: false, total, matchedIds: [], matchedCount: 0 };
  const matchedIds = SETTINGS_SEARCH_SECTIONS.filter((section) => {
    const haystack = normalizeSettingsSearchText(`${section.titleEn} ${section.titleAr} ${section.keywordsEn} ${section.keywordsAr}`);
    return tokens.every((token) => haystack.includes(token));
  }).map((section) => section.id);
  return { query: raw.trim(), active: true, total, matchedIds, matchedCount: matchedIds.length };
}

function settingsSearchHiddenAttr(sectionId, filter = filterSettingsSections(settingsSearchQuery)) {
  return filter.active && !filter.matchedIds.includes(sectionId) ? ' hidden' : '';
}

function settingsSearchStatusText(filter) {
  if (!filter.active) return '';
  if (!filter.matchedCount) {
    const none = uiText('settingsSearchNoResults', 'No settings match');
    return filter.query ? (currentLocale() === 'ar' ? `${none} «${filter.query}»` : `${none} “${filter.query}”`) : none;
  }
  return currentLocale() === 'ar'
    ? `${filter.matchedCount} من ${filter.total} أقسام`
    : `${filter.matchedCount} of ${filter.total} sections`;
}

function settingsSearchHtml(filter = filterSettingsSections(settingsSearchQuery)) {
  const label = uiText('settingsSearchLabel', 'Search settings');
  return `<div class="settings-search" role="search" aria-label="${esc(label)}">
      <label class="sr-only" for="v3-settings-search">${esc(label)}</label>
      <input class="input settings-search-input" id="v3-settings-search" type="search" value="${esc(settingsSearchQuery)}" placeholder="${esc(uiText('settingsSearchPlaceholder', 'Search settings…'))}" aria-label="${esc(label)}" aria-controls="v3-settings-sections" aria-describedby="v3-settings-search-status" autocomplete="off" spellcheck="false" />
      <button type="button" class="btn small settings-search-clear" id="v3-settings-search-clear" data-settings-search-clear${filter.active ? '' : ' hidden'}>${esc(uiText('settingsSearchClear', 'Clear'))}</button>
      <span id="v3-settings-search-status" class="muted small settings-search-status" role="status" aria-live="polite">${esc(settingsSearchStatusText(filter))}</span>
    </div>`;
}

function setSettingsSearchQuery(value, { focus = false } = {}) {
  settingsSearchQuery = String(value ?? '');
  if (state.view === 'settings') renderSettings();
  if (focus) {
    const input = $('#v3-settings-search');
    if (input && typeof input.focus === 'function') {
      input.focus();
      try { if (typeof input.setSelectionRange === 'function') input.setSelectionRange(input.value.length, input.value.length); } catch { /* best-effort caret */ }
    }
  }
}

function clearSettingsSearch({ focus = true } = {}) {
  setSettingsSearchQuery('', { focus });
}

function handleSettingsSearchKeydown(e) {
  if (!e || !e.target || e.target.id !== 'v3-settings-search') return false;
  if (e.key !== 'Escape') return false;
  e.preventDefault?.();
  if (settingsSearchQuery) clearSettingsSearch();
  return true;
}

function renderSettings() {
  const theme = document.documentElement.dataset.themePreference || document.documentElement.dataset.theme;
  const settingsFilter = filterSettingsSections(settingsSearchQuery);
  $('#v3-view').innerHTML = `<div class="view-inner"><div class="view-title-row"><div>${renderShallLogo({ variant: 'full', size: 'md', height: 30 })}<h2 style="margin-top:8px;">Settings</h2><p>Your local workspace, appearance and data boundaries.</p></div></div>
    ${settingsSearchHtml(settingsFilter)}
    <div class="setting-grid" id="v3-settings-sections">
      ${updatesSettingsHtml()}
      <div class="card setting-card account-settings-card" id="v3-account-settings" tabindex="-1" data-settings-section="account"${settingsSearchHiddenAttr('account', settingsFilter)}>${accountSettingsHtml()}</div>
      <div class="card setting-card" data-settings-section="appearance"${settingsSearchHiddenAttr('appearance', settingsFilter)}><h3>Appearance</h3><p>Warm neutral surfaces, calm typography and deliberate spacing. Your choice is stored on this device.</p><div class="theme-row"><button class="btn ${theme === 'system' ? 'primary' : ''}" data-theme-set="system">System</button><button class="btn ${theme === 'light' ? 'primary' : ''}" data-theme-set="light">Warm light</button><button class="btn ${theme === 'dark' ? 'primary' : ''}" data-theme-set="dark">Refined dark</button><button class="btn ${theme === 'midnight' ? 'primary' : ''}" data-theme-set="midnight">Midnight</button><button class="btn ${theme === 'high-contrast' ? 'primary' : ''}" data-theme-set="high-contrast">High contrast</button></div>${logoMotionSettingsHtml()}</div>
      <div class="card setting-card" data-settings-section="language"${settingsSearchHiddenAttr('language', settingsFilter)}><h3>${esc(uiText('settingsLanguage', 'Language & direction'))}</h3><p>${esc(uiText('settingsLanguageDesc', 'Choose the shell language. Navigation and core view headings switch; detailed form content remains English in this foundation.'))}</p><div class="row"><button class="btn ${currentLocale() === 'en' ? 'primary' : ''}" data-locale-set="en">English</button><button class="btn ${currentLocale() === 'ar' ? 'primary' : ''}" data-locale-set="ar">العربية (RTL)</button></div></div>
      <div class="card setting-card" data-settings-section="trust"${settingsSearchHiddenAttr('trust', settingsFilter)}><h3>Operational trust</h3><p>Run live checks for database integrity, migrations, backup freshness, stale leases, QA findings and owner actions.</p><button class="btn primary" id="v3-diagnose">Diagnose Shall</button></div>
      <div class="card setting-card" data-settings-section="diagnostics"${settingsSearchHiddenAttr('diagnostics', settingsFilter)}><h3>Runtime diagnostics</h3><p>Read-only checks for runtime ownership, port ownership, endpoint identity and database readiness. Bundle, startup-login and crash-recovery facts stay <strong>Untested</strong> until a real observation exists.</p><button class="btn" id="v3-runtime-diagnostics">Open runtime diagnostics</button></div>
      <div class="card setting-card" data-settings-section="experience-mode"${settingsSearchHiddenAttr('experience-mode', settingsFilter)}><h3>Experience mode</h3><p>${esc(modeMetaFor(state.mode).description)} Changing mode never changes tasks, access or conversation state.</p><div class="row">${Object.entries(MODE_META).map(([key]) => `<button class="btn ${state.mode === key ? 'primary' : ''}" data-mode-set="${key}">${esc(modeMetaFor(key).label)}</button>`).join('')}</div></div>
      <div class="card setting-card" data-settings-section="workspace"${settingsSearchHiddenAttr('workspace', settingsFilter)}><h3>Workspace</h3><p>${state.projects.length} project${state.projects.length === 1 ? '' : 's'} available. Active project: <strong>${esc(state.projects.find((p) => p.id === state.projectId)?.name || 'All projects')}</strong>.</p><div class="row"><a class="btn" href="/classic">Classic dashboard</a><a class="btn" href="/classic#settings">Providers &amp; devices</a></div></div>
      <div class="card setting-card" data-settings-section="privacy"${settingsSearchHiddenAttr('privacy', settingsFilter)}><h3>Data &amp; privacy</h3><p>State lives in the canonical SQLite store outside the repository. Remote access is authenticated per device; no public ports are required. Export and backup evidence are available in the classic dashboard.</p><a class="btn" href="/classic#cost">Cost &amp; governance</a></div>
      <div class="card setting-card" data-settings-section="permissions"${settingsSearchHiddenAttr('permissions', settingsFilter)}><h3>Permissions</h3><p>Auto is policy-bounded. Manual is read / plan / proposal only. Full Admin Access requires an explicit, expiring grant for the active project; it remains isolated from other projects and spending policy.</p><div class="row"><span class="badge orange">${esc(state.permissionMode === 'full_admin' && state.permissionGrant ? 'Full Admin Access · ' + state.permissionGrant.scopeType.replace('_', ' ') + ' · expires ' + fmtTime(state.permissionGrant.expiresAt) : state.permissionMode === 'manual' ? 'Manual · read-only' : 'Auto · policy-bounded')}</span>${state.permissionGrant ? '<button class="btn small" id="v3-settings-revoke-permission">Revoke access</button>' : ''}</div><div class="muted small" style="margin-top:6px;">Grant creation, expiry and revocation are recorded in the permission audit.</div></div>
      <div class="card setting-card" data-settings-section="local-models"${settingsSearchHiddenAttr('local-models', settingsFilter)}><h3>Local models</h3><p>Sync installed Ollama models into this workspace's selectable model catalog. This does not download models or change spending limits.</p><button class="btn" id="v3-sync-local-models">Sync installed local models</button></div>
      <div class="card setting-card" id="v3-pwa-install-card" data-settings-section="install"${settingsSearchHiddenAttr('install', settingsFilter)} ${pwaInstallPrompt ? '' : 'hidden'}><h3>Install Shall</h3><p>Install this workspace as a standalone app for a focused window and offline shell. Your browser provides the install prompt; nothing installs automatically and no store submission is implied.</p><button class="btn primary" id="v3-pwa-install">Install app</button></div>
      <div class="card setting-card" data-settings-section="owner-report"${settingsSearchHiddenAttr('owner-report', settingsFilter)}><h3>Owner report</h3><p>Print-ready branded runtime snapshot using the approved 53B logo. Print or save it as PDF from the report page.</p><a class="btn" href="/reports/owner" target="_blank" rel="noopener">Open owner report</a></div><div class="card setting-card" data-settings-section="build"${settingsSearchHiddenAttr('build', settingsFilter)}><h3>This build</h3><p>V3.0 workspace shell · same authoritative runtime and scheduler as desktop. <span class="muted">Local-first, zero additional spend by default.</span></p><button class="btn" id="v3-reload">Reload workspace</button></div>
    </div>
    <div class="card" style="margin-top:10px;" data-settings-section="mode-guide"${settingsSearchHiddenAttr('mode-guide', settingsFilter)}><strong>Mode &amp; permission guide</strong><div class="setting-grid" style="margin-top:8px;">${Object.entries(MODE_HELP).map(([mode, text]) => `<div><strong>${esc(mode[0].toUpperCase() + mode.slice(1))}</strong><div class="muted small">${esc(text)}</div></div>`).join('')}</div></div></div>`;
  try { ensureUiStyles(); syncQuickControls(); } catch { /* additive module styles are best-effort */ }
  const revokeSettings = $('#v3-settings-revoke-permission'); if (revokeSettings) revokeSettings.onclick = async () => { await revokePermissionGrant(); renderSettings(); };
  const syncLocal = $('#v3-sync-local-models'); if (syncLocal) syncLocal.onclick = async () => { try { const r = await post('/api/v1/models/sync-local', {}); const added = r.inserted || 0; const updated = r.updated || 0; toast(`Synced ${r.synced} installed local model(s): ${added} new, ${updated} known.`); await refreshModelOptions(); } catch (error) { toast(error.message); } };
  const pwaInstall = $('#v3-pwa-install'); if (pwaInstall) pwaInstall.onclick = async () => { if (!pwaInstallPrompt) return; const promptEvent = pwaInstallPrompt; pwaInstallPrompt = null; try { await promptEvent.prompt(); const choice = await promptEvent.userChoice; toast(choice.outcome === 'accepted' ? 'Install accepted — the browser will finish installing Shall.' : 'Install prompt dismissed.'); } catch (error) { toast(error.message); } const card = $('#v3-pwa-install-card'); if (card) card.hidden = true; };
}

// ---------------------------------------------------------------------------
// V6.4 account UI — neutral footer, verified identity menu, Account & Login
// ---------------------------------------------------------------------------
// The browser never guesses an identity. It asks the runtime first:
//   GET  /api/v1/auth/status       is sign-in configured, is there a session?
//   GET  /api/v1/auth/me           the verified identity (only after signed-in status)
//   POST /api/v1/auth/google/start { url } for the Google redirect
//   POST /api/v1/auth/logout       { scope: 'here' | 'all' }
// Routes absent (404/405/501) mean this runtime is still legacy local-only: the
// existing single-owner workspace stays reachable and the footer says so
// honestly, never showing a fake Google identity. Any other failure while
// checking an auth-enabled runtime fails closed: no projects, conversations,
// queue counts, badges or drafts are loaded until the account service answers.
const AUTH_STATUS_PATH = '/api/v1/auth/status';
const AUTH_ME_PATH = '/api/v1/auth/me';
const AUTH_START_PATH = '/api/v1/auth/google/start';
const AUTH_LOGOUT_PATH = '/api/v1/auth/logout';
// Optional wires the runtime may add later. 404/405/501 is reported honestly.
const AUTH_LOCK_PATH = '/api/v1/auth/lock';
const AUTH_SESSIONS_PATH = '/api/v1/auth/sessions';
const AUTH_ACCOUNT_SCOPE_KEY = 'shall.v3.accountScope';
const AUTH_AUTO_LOCK_KEY = 'shall.v3.autoLockMinutes';
const AUTH_USER_ICON = '<svg class="account-icon" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20.5c.6-3.6 3.5-5.8 7.5-5.8s6.9 2.2 7.5 5.8"/></svg>';
const AUTH_GOOGLE_G = '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false"><path fill="#4285F4" d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z"/><path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z"/><path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z"/></svg>';
const AUTH_AUTO_LOCK_OPTIONS = [['0', 'Off'], ['5', 'After 5 minutes'], ['15', 'After 15 minutes'], ['30', 'After 30 minutes'], ['60', 'After 60 minutes']];

function defaultAuthState() {
  return {
    phase: 'pending', reason: null, configured: null, checked: false, blocked: false,
    user: null, session: null, policy: null, error: null, notice: null, busy: null,
    menuOpen: false, screen: 'welcome', settingsOpen: false,
    locked: false, lockedAt: null, lockMode: null, lockFailure: null,
    sessions: null, sessionsError: null, sessionsLoading: false,
    probe: null, lastCheckedAt: null, epoch: 0,
  };
}

function authIsSignedIn() { return state.auth.phase === 'signed_in' && Boolean(state.auth.user); }
function authContentAllowed() { return !state.auth.blocked && !state.auth.locked; }
function authPhaseLabel() {
  const a = state.auth;
  if (a.locked) return 'Locked';
  if (a.phase === 'signed_in' && a.user) return `Signed in with ${signInMethodLabel(a.user.method)}`;
  if (a.phase === 'signed_out') return 'Not signed in';
  if (a.phase === 'local') return 'Local workspace (not signed in)';
  if (a.phase === 'error') return 'Account status unavailable';
  return 'Checking account status';
}

// --- response normalisation (tolerant of nested {auth|account|session} shapes)
function authFirstString(...values) {
  for (const value of values) if (typeof value === 'string' && value.trim()) return value.trim();
  return null;
}
function authFirstBool(...values) {
  for (const value of values) if (value === true || value === false) return value;
  return null;
}
function authObjects(data, depth = 0, out = []) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || depth > 3) return out;
  out.push(data);
  for (const key of ['auth', 'authentication', 'account', 'session', 'google', 'oauth', 'oauth2', 'config', 'sessionPolicy', 'policy']) {
    const value = data[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) authObjects(value, depth + 1, out);
  }
  return out;
}
function authPick(data, keys) {
  for (const source of authObjects(data)) {
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined && source[key] !== null && source[key] !== '') return source[key];
    }
  }
  return null;
}
const AUTH_STATUS_TOKENS = ['signed_in', 'signed-in', 'signedin', 'authenticated', 'active', 'valid', 'signed_out', 'signed-out', 'signedout', 'unauthenticated', 'anonymous', 'locked', 'legacy', 'local', 'local_only', 'local-only', 'unconfigured', 'not_configured', 'not-configured', 'disabled', 'off', 'none'];
function authStatusText(data) {
  for (const source of authObjects(data)) {
    for (const key of ['authStatus', 'auth_status', 'status', 'state', 'authenticationState', 'authentication_state']) {
      const raw = source[key];
      if (typeof raw !== 'string') continue;
      const token = raw.trim().toLowerCase().replace(/\s+/g, '_');
      if (AUTH_STATUS_TOKENS.includes(token)) return token;
    }
  }
  return '';
}
function normalizeAuthStatus(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { kind: 'unrecognized' };
  const text = authStatusText(data);
  const configured = authFirstBool(authPick(data, ['configured', 'isConfigured', 'authConfigured', 'googleConfigured', 'oauthConfigured']));
  const enabled = authFirstBool(authPick(data, ['enabled', 'authEnabled', 'googleEnabled', 'loginEnabled']));
  const signedIn = authFirstBool(authPick(data, ['signedIn', 'signed_in', 'authenticated', 'isAuthenticated', 'hasSession']));
  const locked = authFirstBool(authPick(data, ['locked', 'isLocked'])) === true || text === 'locked';
  const legacy = authFirstBool(authPick(data, ['legacy', 'legacyLocal', 'legacyMode'])) === true || ['legacy', 'local', 'local_only', 'local-only'].includes(text);
  if (legacy) return { kind: 'local', reason: 'legacy', configured: false };
  if (['unconfigured', 'not_configured', 'not-configured', 'disabled', 'off'].includes(text)) return { kind: 'local', reason: 'unconfigured', configured: false };
  if (text === 'locked') return { kind: 'signed_in', locked: true, configured: true };
  if (['signed_in', 'signed-in', 'signedin', 'authenticated', 'active', 'valid'].includes(text) || signedIn === true) return { kind: 'signed_in', locked, configured: true };
  if (['signed_out', 'signed-out', 'signedout', 'unauthenticated', 'anonymous', 'none'].includes(text) || signedIn === false) {
    if (configured === false || enabled === false) return { kind: 'local', reason: 'unconfigured', configured: false };
    return { kind: 'signed_out', configured: configured ?? true };
  }
  if (configured === false || enabled === false) return { kind: 'local', reason: 'unconfigured', configured: false };
  if (configured === true || enabled === true) return { kind: 'signed_out', configured: true };
  return { kind: 'unrecognized' };
}
function extractAuthUser(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  // Runtime shape: { signedIn, principal:{accountId,userId,displayName,email,...}, session, identity:{provider,issuer,subject,verifiedAt} }.
  const topIdentity = data.identity && typeof data.identity === 'object' && !Array.isArray(data.identity) ? data.identity : {};
  const candidates = [data.user, data.account, data.principal, data.profile, data.me, data.account?.user, data.auth?.user, data.identity, data];
  const src = candidates.find((candidate) => candidate && typeof candidate === 'object' && !Array.isArray(candidate));
  if (!src) return null;
  const identity = src.identity && typeof src.identity === 'object' && !Array.isArray(src.identity) ? src.identity : topIdentity;
  const name = authFirstString(src.displayName, src.display_name, src.name, src.fullName, src.full_name, identity.displayName, identity.name, src.google?.name, data.displayName, data.name);
  const email = authFirstString(src.email, src.emailAddress, src.email_address, identity.email, src.google?.email, data.email);
  const emailVerifiedFlag = authFirstBool(src.emailVerified, src.email_verified, identity.emailVerified, identity.email_verified, src.google?.emailVerified, data.emailVerified);
  const emailVerifiedKnown = emailVerifiedFlag !== null;
  const emailVerified = emailVerifiedFlag === true;
  const provider = authFirstString(src.provider, src.signInMethod, src.sign_in_method, src.providerId, src.authProvider, identity.provider, src.google?.provider, data.provider, data.signInMethod, data.sign_in_method);
  const subject = authFirstString(src.subject, src.sub, identity.subject, identity.sub);
  const identityKey = authFirstString(src.identityKey, src.identity_key, identity.identityKey, identity.identity_key, data.identityKey)
    || (provider && provider.toLowerCase().includes('google') && subject ? `google:${subject}` : null);
  const identityVerifiedAt = authFirstString(identity.verifiedAt, identity.verified_at, src.identityVerifiedAt, src.verifiedAt);
  const issuer = authFirstString(identity.issuer, src.issuer);
  const accountId = authFirstString(src.accountId, src.account_id, data.accountId, data.account_id);
  const userId = authFirstString(src.userId, src.user_id, data.userId, data.user_id);
  const rawId = src.id ?? userId ?? src.user_id ?? accountId ?? src.account_id ?? identity.id ?? subject ?? null;
  const id = rawId === null || rawId === undefined ? null : String(rawId);
  const method = provider || (identityKey && identityKey.startsWith('google:') ? 'google' : null);
  if (!name && !email && !identityKey && !id && !method) return null;
  return { name, email, emailVerified, emailVerifiedKnown, identityVerifiedAt, issuer, identityKey, id, accountId, userId, method };
}
function signInMethodLabel(method) {
  const raw = String(method || '').toLowerCase();
  if (!raw) return 'Not reported';
  if (raw.includes('google')) return 'Google';
  if (raw === 'password' || raw.includes('local password')) return 'Local password';
  if (raw.includes('passkey')) return 'Passkey';
  return String(method);
}
function authSessionValue(datas, keys) {
  for (const data of datas) {
    if (!data || typeof data !== 'object') continue;
    for (const source of authObjects(data)) {
      const session = source.session;
      if (session && typeof session === 'object' && !Array.isArray(session)) {
        for (const key of keys) if (session[key] !== undefined && session[key] !== null && session[key] !== '') return session[key];
      }
    }
  }
  const flatKeys = ['sessionId', 'session_id', 'channel', 'issuedAt', 'authenticatedAt', 'expiresAt', 'idleExpiresAt', 'reauthenticatedAt', 'lastReauthAt', 'lastSeenAt', 'lastUsedAt', 'absoluteExpiresAt'];
  for (const data of datas) {
    if (!data || typeof data !== 'object') continue;
    for (const key of keys) if (flatKeys.includes(key) && data[key] !== undefined && data[key] !== null && data[key] !== '') return data[key];
  }
  return null;
}
function extractAuthSession(meData, statusData) {
  const datas = [meData, statusData];
  const pick = (keys) => authSessionValue(datas, keys);
  const locked = authFirstBool(authPick(meData, ['locked', 'isLocked']), authPick(statusData, ['locked', 'isLocked'])) === true;
  return {
    id: pick(['id', 'sessionId', 'session_id']), channel: pick(['channel']),
    createdAt: pick(['createdAt', 'created_at', 'issuedAt', 'authenticatedAt']),
    lastReauthAt: pick(['lastReauthAt', 'last_reauth_at', 'reauthenticatedAt']),
    lastSeenAt: pick(['lastSeenAt', 'last_seen_at', 'lastUsedAt']),
    expiresAt: pick(['expiresAt', 'expires_at', 'absoluteExpiresAt']),
    idleExpiresAt: pick(['idleExpiresAt', 'idle_expires_at']), locked,
  };
}
function authDurationMs(value) { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : null; }
function authDurationMinutes(value) { const n = Number(value); return Number.isFinite(n) && n > 0 ? n * 60000 : null; }
function extractAuthPolicy(statusData, meData) {
  const datas = [statusData, meData];
  const get = (keys) => { for (const data of datas) { const value = authPick(data, keys); if (value !== null && value !== undefined && value !== '') return value; } return null; };
  return {
    idleTtlMs: authDurationMs(get(['idleTtlMs', 'idleTimeoutMs', 'sessionIdleTtlMs', 'sessionIdleTimeoutMs'])) ?? authDurationMinutes(get(['idleTimeoutMinutes', 'idleMinutes'])),
    absoluteTtlMs: authDurationMs(get(['absoluteTtlMs', 'absoluteTimeoutMs', 'absoluteSessionTtlMs'])) ?? authDurationMinutes(get(['absoluteTimeoutMinutes', 'absoluteTtlMinutes'])),
    reAuthWindowMs: authDurationMs(get(['reAuthWindowMs', 'reauthWindowMs', 'reauthenticateWindowMs'])) ?? authDurationMinutes(get(['reAuthWindowMinutes', 'reauthWindowMinutes'])),
  };
}
function formatAuthDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const minutes = Math.round(n / 60000);
  if (minutes < 60) return `${minutes} min`;
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
function accountPolicyText(policy) {
  if (!policy) return '';
  const parts = [];
  if (policy.idleTtlMs) parts.push(`idle timeout ${formatAuthDuration(policy.idleTtlMs)}`);
  if (policy.absoluteTtlMs) parts.push(`absolute timeout ${formatAuthDuration(policy.absoluteTtlMs)}`);
  if (policy.reAuthWindowMs) parts.push(`fresh re-auth window ${formatAuthDuration(policy.reAuthWindowMs)}`);
  return parts.join(' · ');
}
function authStartUrl(data) {
  if (!data) return null;
  if (typeof data === 'string') return data.trim() || null;
  const candidates = [data.url, data.authorizationUrl, data.authorizeUrl, data.authUrl, data.redirectUrl, data.redirectTo, data.location, data.google?.authorizationUrl, data.google?.url, data.auth?.authorizationUrl, data.auth?.url];
  return candidates.find((value) => typeof value === 'string' && value.trim()) || null;
}
function isSafeAuthRedirect(raw) {
  const value = String(raw || '').trim();
  if (!value) return false;
  if (value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) return true;
  try {
    const url = new URL(value, 'http://localhost');
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase();
    if (url.protocol === 'https:' && (host === 'accounts.google.com' || host === 'accounts.googleusercontent.com')) return true;
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return true;
    const here = (typeof location !== 'undefined' && location.origin) ? location.origin : null;
    return Boolean(here && url.origin === here);
  } catch { return false; }
}
async function authJsonRequest(path, { method = 'GET', body } = {}) {
  try {
    const headers = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(path, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
    let text = ''; try { text = await res.text(); } catch { text = ''; }
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { ok: Boolean(res.ok), status: Number(res.status) || 0, data };
  } catch (error) {
    return { ok: false, status: 0, data: null, networkError: error };
  }
}

// --- local convenience mirrors are account-scoped, never authoritative data
function accountScopeFor(user) { return String(user?.identityKey || user?.id || user?.email || '').trim(); }
function clearAccountMirrors() {
  try {
    const drop = [];
    if (typeof localStorage.length === 'number' && typeof localStorage.key === 'function') {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('shall.v3.draft.') || key.startsWith('shall.v3.conversation.'))) drop.push(key);
      }
    }
    for (const key of drop) localStorage.removeItem(key);
    for (const key of [AUTH_ACCOUNT_SCOPE_KEY, 'shall.v3.project', 'shall.v3.workspaceId', 'shall.v3.primaryTab', 'shall.v3.expanded', 'shall.v3.permission']) localStorage.removeItem(key);
  } catch { /* localStorage is only a reload convenience mirror */ }
  state.progressExpanded = new Set(); state.permissionMode = 'auto'; state.permissionGrant = null;
}
function applyAccountScope(user) {
  const scope = accountScopeFor(user); if (!scope) return;
  let stored = null; try { stored = localStorage.getItem(AUTH_ACCOUNT_SCOPE_KEY); } catch { stored = null; }
  if (stored !== scope) {
    clearAccountMirrors();
    try { localStorage.setItem(AUTH_ACCOUNT_SCOPE_KEY, scope); } catch { /* mirror only */ }
  }
}
function resetWorkspaceMemory() {
  state.auth.epoch += 1;
  clearTimeout(state.chatTimer); clearTimeout(state.progressTimer); clearTimeout(state.draftTimer); clearTimeout(state.queueTimer);
  state.chatTimer = null; state.progressTimer = null; state.draftTimer = null; state.queueTimer = null;
  resetEmergencyState();
  state.projectRuns = []; state.queueItems = []; state.queueCounts = { running: 0, queued: 0, waiting: 0 };
  state.queueExpanded = new Set(); state.queueEdit = null; state.queueUndo = null; state.queueNotice = null; state.queueError = null; state.queueLoaded = false;
  state.goals = []; state.goalsLoaded = false; state.goalSelectionId = null; state.goalPickerContext = null; state.goalCreateContext = null;
  state.workspaces = []; state.workspacesError = null; state.projects = []; state.projectsWorkspaceId = null; state.projectsError = null;
  state.conversations = []; state.messages = []; state.actions = []; state.actionCounts = 0; state.roles = []; state.devices = []; state.remotePair = null;
  state.backlogs = []; state.backlogItems = []; state.backlogSelected = new Set(); state.progress = []; state.progressDetails = {}; state.progressExpanded = new Set(); state.pendingFiles = [];
  state.permissionGrant = null; state.permissionMode = 'auto';
  nav = null; navContext = null;
  sidebarModel = null; sidebarFocusId = null;
  sidebarOffsets = { pinned: 0, projects: 0, recents: 0 };
  if (sidebarModelAvailable()) {
    sidebarDrawerState = createSidebarDrawerState({ width: innerWidth });
    const app = $('#v3-app'); if (app) app.classList.remove('sidebar-open');
    const scrim = $('#v3-scrim'); if (scrim) scrim.hidden = true;
    if (document.body && document.body.style) document.body.style.overflow = '';
  }
  for (const sel of ['#v3-projects', '#v3-conversations', '#v3-primary-tabs', '#v3-header-tabs', '#v3-nav', '#v3-view', '#v3-panel-body', '#v3-attach-chips']) { const el = $(sel); if (el) el.innerHTML = ''; }
  { const el = $('#v3-sidebar-groups'); if (el) el.innerHTML = ''; }
  for (const sel of ['#v3-project-select', '#v3-agent-select', '#v3-workspace-select']) { const el = $(sel); if (el) el.innerHTML = ''; }
  // Screen-reader live text and status lines can carry the previous project /
  // conversation name; clear them with the visible content on sign-out/lock.
  for (const sel of ['#v3-route-status', '#v3-workspace-status', '#v3-permission-status', '#v3-composer-status', '#v3-nav-alert']) { const el = $(sel); if (el) { el.textContent = ''; if (sel === '#v3-nav-alert') el.hidden = true; } }
  const input = $('#v3-input'); if (input) input.value = '';
  const dot = $('#v3-bottom-action-dot'); if (dot) dot.hidden = true;
  const panel = $('#v3-panel'); if (panel) panel.hidden = true;
  const queueBox = $('#v3-queue-ui'); if (queueBox) { queueBox.innerHTML = ''; queueBox.hidden = true; }
}

// --- account state resolution (status first, /me only after a signed-in status)
function setAccountError(message) {
  const a = state.auth;
  a.phase = 'error'; a.blocked = true; a.locked = false; a.lockMode = null; a.lockedAt = null; a.user = null; a.session = null; a.policy = null; a.error = message; a.busy = null;
  closeAccountMenu({ restoreFocus: false });
  renderAccountFooter();
  return a;
}
function settleSignedOutAccount(reason, message) {
  const a = state.auth;
  a.phase = 'signed_out'; a.blocked = true; a.locked = false; a.lockMode = null; a.lockedAt = null; a.user = null; a.session = null; a.policy = null; a.configured = true;
  a.reason = reason || 'signed-out'; a.error = message || null; a.screen = 'welcome'; a.settingsOpen = false; a.busy = null;
  clearAccountMirrors();
  closeAccountMenu({ restoreFocus: false });
  renderAccountFooter();
  return a;
}
function settleLocalAccount(reason) {
  const a = state.auth;
  let hadScope = null; try { hadScope = localStorage.getItem(AUTH_ACCOUNT_SCOPE_KEY); } catch { hadScope = null; }
  if (hadScope) clearAccountMirrors();
  a.phase = 'local'; a.blocked = false; a.locked = false; a.lockMode = null; a.lockedAt = null; a.user = null; a.session = null; a.policy = null;
  a.configured = false; a.reason = reason || 'unconfigured'; a.error = null; a.screen = 'welcome'; a.settingsOpen = false; a.busy = null;
  renderAccountFooter();
  return a;
}
async function resolveAccount() {
  const a = state.auth;
  a.phase = 'pending'; a.blocked = true; a.configured = null; a.error = null; a.notice = null; a.user = null; a.session = null; a.policy = null;
  a.locked = false; a.lockMode = null; a.lockedAt = null; a.lockFailure = null; a.reason = null; a.checked = false;
  renderAccountFooter();
  const res = await authJsonRequest(AUTH_STATUS_PATH);
  a.checked = true; a.lastCheckedAt = new Date().toISOString();
  a.probe = { path: AUTH_STATUS_PATH, http: res.status || 0, at: a.lastCheckedAt };
  try {
    if (res.networkError || !res.status) return setAccountError('The account service could not be reached. Workspace data was not loaded.');
    if (res.status === 401 || res.status === 403) return settleSignedOutAccount('unauthenticated');
    if (res.status === 404 || res.status === 405 || res.status === 501) return settleLocalAccount(res.status === 404 ? 'unconfigured' : 'unavailable');
    if (!res.ok) return setAccountError(`The account service answered HTTP ${res.status}. Workspace data was not loaded.`);
    const norm = normalizeAuthStatus(res.data);
    if (norm.kind === 'local') return settleLocalAccount(norm.reason || 'unconfigured');
    if (norm.kind === 'signed_out') return settleSignedOutAccount('signed-out');
    if (norm.kind === 'signed_in') {
      const me = await authJsonRequest(AUTH_ME_PATH);
      a.probe.me = { path: AUTH_ME_PATH, http: me.status || 0, at: new Date().toISOString() };
      if (me.networkError) return setAccountError('Signed in, but your identity could not be verified because the account service could not be reached. Workspace data was not loaded.');
      if (me.status === 401 || me.status === 403) return settleSignedOutAccount('session-expired', 'Your session could not be verified. Sign in again.');
      if (!me.ok) return setAccountError(`Signed in, but your identity could not be verified (HTTP ${me.status || 0}). Workspace data was not loaded.`);
      const user = extractAuthUser(me.data);
      if (!user) return setAccountError('The account service did not return a verifiable identity. Workspace data was not loaded.');
      a.user = user; a.session = extractAuthSession(me.data, res.data); a.policy = extractAuthPolicy(res.data, me.data);
      a.phase = 'signed_in'; a.configured = true; a.error = null; a.reason = null; a.blocked = false; a.notice = null; a.screen = 'welcome';
      applyAccountScope(user);
      if (norm.locked || a.session.locked) { a.locked = true; a.lockMode = 'server'; a.lockedAt = new Date().toISOString(); }
      else { a.locked = false; a.lockMode = null; a.lockedAt = null; }
      renderAccountFooter();
      return a;
    }
    return setAccountError('The account service returned a status this client does not recognize. Workspace data was not loaded.');
  } catch (error) {
    return setAccountError('The account service response could not be read. Workspace data was not loaded.');
  }
}

// --- footer control: neutral icon only, verified name only after /me succeeded
function accountFooterCopy() {
  const a = state.auth;
  if (a.locked) return { title: 'Locked', subtitle: 'Unlock to continue', aria: 'Account locked — unlock to continue' };
  if (a.phase === 'signed_in' && a.user) {
    const name = a.user.name || (a.user.email ? a.user.email.split('@')[0] : 'Google account');
    const methodLabel = signInMethodLabel(a.user.method);
    return { title: name, subtitle: methodLabel === 'Not reported' ? 'Signed in' : `${methodLabel} · signed in`, aria: `Account menu for ${name}` };
  }
  if (a.phase === 'signed_out') return { title: 'Sign in', subtitle: 'Not signed in', aria: 'Sign in — account menu' };
  if (a.phase === 'local') return { title: 'Local workspace', subtitle: a.reason === 'unconfigured' || a.reason === 'unavailable' ? 'Not signed in · sign-in not configured' : 'Not signed in', aria: 'Account menu — local workspace, not signed in' };
  if (a.phase === 'error') return { title: 'Account unavailable', subtitle: 'Not signed in', aria: 'Account menu — account status unavailable, not signed in' };
  if (a.phase === 'pending') return { title: 'Checking account…', subtitle: 'Not signed in yet', aria: 'Checking account status' };
  return { title: 'Account', subtitle: 'Not signed in', aria: 'Account menu' };
}
function applyAuthChrome() {
  const blocked = Boolean(state.auth.blocked || state.auth.phase === 'pending');
  const app = $('#v3-app'); if (!app) return;
  app.classList.toggle('auth-blocked', blocked);
  app.classList.toggle('auth-signed-in', state.auth.phase === 'signed_in');
  const bottom = $('#v3-bottom'); if (bottom) bottom.hidden = blocked;
  if (bottom && sidebarModelAvailable()) bottom.hidden = true;
  renderEmergencyChrome();
}
function renderAccountFooter() {
  const btn = $('#v3-account-button'); if (!btn) return;
  const copy = accountFooterCopy();
  btn.innerHTML = `${AUTH_USER_ICON}<span class="account-copy"><strong>${esc(copy.title)}</strong><span>${esc(copy.subtitle)}</span></span><span class="account-chevron" aria-hidden="true">⌃</span>`;
  btn.setAttribute('aria-label', copy.aria);
  btn.setAttribute('aria-haspopup', 'menu');
  btn.setAttribute('aria-expanded', state.auth.menuOpen ? 'true' : 'false');
  btn.setAttribute('aria-controls', 'v3-account-menu');
  btn.title = copy.aria;
  applyAuthChrome();
}
function googleSignInButtonHtml(label = 'Sign in with Google') {
  const busy = state.auth.busy === 'signin';
  return `<button type="button" class="google-signin-button" data-auth-action="signin"${busy ? ' disabled aria-busy="true"' : ''}>${AUTH_GOOGLE_G}<span>${esc(label)}</span></button>`;
}
function accountNoticeHtml() {
  const n = state.auth.notice;
  if (!n || !n.text) return '';
  return `<div class="account-notice ${n.kind === 'ok' ? 'ok' : 'error'}" role="status" aria-live="polite">${esc(n.text)}</div>`;
}
function autoLockMinutes() {
  let value = '0'; try { value = localStorage.getItem(AUTH_AUTO_LOCK_KEY) || '0'; } catch { value = '0'; }
  return AUTH_AUTO_LOCK_OPTIONS.some(([minutes]) => minutes === value) ? Number(value) : 0;
}

// --- menu markup and behaviour
let accountMenuReturnFocus = null;
let accountUiBound = false;
let accountMenuBound = false;
function accountMenuItem(action, label, { primary = false, hint = '', kbd = '' } = {}) {
  return `<button type="button" role="menuitem" class="account-menu-item${primary ? ' primary' : ''}" data-account-action="${esc(action)}"><span>${esc(label)}</span>${hint ? `<span class="account-menu-hint">${esc(hint)}</span>` : ''}${kbd ? `<kbd>${esc(kbd)}</kbd>` : ''}</button>`;
}
function accountMenuHtml() {
  const a = state.auth;
  if (a.locked) return `<div class="account-menu-head" role="none"><div class="account-menu-name">Shall is locked</div><div class="account-menu-email muted small">Unlock with Google to continue.</div></div>`;
  if (a.phase === 'signed_in' && a.user) {
    const name = a.user.name || a.user.email || 'Google account';
    const emailLine = a.user.email
      ? `<div class="account-menu-email"><span dir="auto">${esc(a.user.email)}</span>${authVerificationBadgesHtml(a.user)}</div>`
      : `<div class="account-menu-email">${authVerificationBadgesHtml(a.user)}</div>`;
    return `<div class="account-menu-head" role="none"><div class="account-menu-name" dir="auto">${esc(name)}</div>${emailLine}<div class="account-menu-method muted small">Signed in with ${esc(signInMethodLabel(a.user.method))}</div></div>
      <div class="account-menu-sep" role="separator"></div>
      ${accountMenuItem('settings', 'Settings', { primary: true, kbd: '⌘,' })}
      ${accountMenuItem('account-settings', 'Account & Login', { hint: 'identity · sessions' })}
      ${accountMenuItem('emergency', 'Emergency controls', { hint: 'stop · pause · revoke' })}
      <div class="account-menu-sep" role="separator"></div>
      ${accountMenuItem('switch-account', 'Switch account')}
      ${accountMenuItem('add-account', 'Add Google account')}
      ${accountMenuItem('sessions', 'Manage sessions & devices')}
      <div class="account-menu-sep" role="separator"></div>
      ${accountMenuItem('lock', 'Lock Shall')}
      ${accountMenuItem('sign-out', 'Sign out')}`;
  }
  if (a.phase === 'signed_out') {
    return `<div class="account-menu-head" role="none"><div class="account-menu-name">Not signed in</div><div class="account-menu-email muted small">Sign in with your verified Google account to see your own work.</div></div>
      ${accountMenuItem('signin', 'Sign in with Google', { primary: true })}
      <div class="account-menu-sep" role="separator"></div>
      ${accountMenuItem('settings', 'Settings', { hint: 'Account & Login' })}
      ${accountMenuItem('help', 'Help & connection diagnostics')}`;
  }
  if (a.phase === 'local') {
    const sub = a.reason === 'unconfigured' || a.reason === 'unavailable' ? 'Not signed in — Google sign-in is not configured on this runtime.' : 'Not signed in — legacy local mode. No Google identity is connected.';
    return `<div class="account-menu-head" role="none"><div class="account-menu-name">Local workspace</div><div class="account-menu-email muted small">${esc(sub)}</div></div>
      ${accountMenuItem('signin', 'Sign in with Google', { primary: true, hint: 'attempt sign-in' })}
      <div class="account-menu-sep" role="separator"></div>
      ${accountMenuItem('settings', 'Settings', { hint: 'Account & Login' })}
      ${accountMenuItem('emergency', 'Emergency controls', { hint: 'stop · pause · revoke' })}
      ${accountMenuItem('help', 'Help & connection diagnostics')}`;
  }
  if (a.phase === 'error') {
    return `<div class="account-menu-head" role="none"><div class="account-menu-name">Account status unavailable</div><div class="account-menu-email muted small">Not signed in. Workspace data is not loaded until the account service answers.</div></div>
      ${accountMenuItem('retry', 'Retry account check', { primary: true })}
      <div class="account-menu-sep" role="separator"></div>
      ${accountMenuItem('settings', 'Settings', { hint: 'Account & Login' })}
      ${accountMenuItem('help', 'Help & connection diagnostics')}`;
  }
  return `<div class="account-menu-head" role="none"><div class="account-menu-name">Checking account…</div><div class="account-menu-email muted small">Workspace content is not loaded yet.</div></div>
    ${accountMenuItem('settings', 'Settings', { hint: 'Account & Login' })}
    ${accountMenuItem('help', 'Help & connection diagnostics')}`;
}
function ensureAccountMenuElement() {
  let menu = $('#v3-account-menu');
  if (!menu) {
    menu = document.createElement('div');
    menu.id = 'v3-account-menu'; menu.className = 'account-menu';
    menu.setAttribute('role', 'menu'); menu.setAttribute('aria-labelledby', 'v3-account-button'); menu.setAttribute('aria-orientation', 'vertical');
    menu.hidden = true;
    document.body.appendChild(menu);
  }
  if (!accountMenuBound) {
    accountMenuBound = true;
    menu.addEventListener('click', (event) => {
      const item = event.target?.closest?.('[data-account-action]');
      if (item) runAccountMenuAction(item.dataset.accountAction);
    });
  }
  return menu;
}
function renderAccountMenu() {
  const menu = ensureAccountMenuElement(); if (!menu) return;
  menu.innerHTML = accountMenuHtml();
}
function positionAccountMenu() {
  const btn = $('#v3-account-button'); const menu = $('#v3-account-menu');
  if (!btn || !menu || typeof btn.getBoundingClientRect !== 'function') return;
  const rect = btn.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement?.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement?.clientHeight || 768;
  const width = Math.min(300, Math.max(220, vw - 16));
  menu.style.width = width + 'px';
  menu.style.left = Math.max(8, Math.min(rect.left, vw - width - 8)) + 'px';
  const above = Math.max(180, rect.top - 12);
  if (above < 260 && vh - rect.bottom > 180) {
    menu.style.top = (rect.bottom + 8) + 'px'; menu.style.bottom = 'auto';
    menu.style.maxHeight = Math.min(560, vh - rect.bottom - 16) + 'px';
  } else {
    menu.style.top = 'auto'; menu.style.bottom = Math.max(8, vh - rect.top + 8) + 'px';
    menu.style.maxHeight = Math.min(560, above) + 'px';
  }
}
function openAccountMenu() {
  if (state.auth.locked) return;
  const btn = $('#v3-account-button');
  accountMenuReturnFocus = btn || document.activeElement;
  const menu = ensureAccountMenuElement();
  menu.innerHTML = accountMenuHtml();
  menu.hidden = false;
  state.auth.menuOpen = true;
  if (btn) btn.setAttribute('aria-expanded', 'true');
  positionAccountMenu();
  const first = menu.querySelector('[role="menuitem"]');
  if (first) { try { first.focus({ preventScroll: true }); } catch { /* focus is best-effort */ } }
}
function closeAccountMenu({ restoreFocus = false } = {}) {
  const wasOpen = state.auth.menuOpen;
  const menu = $('#v3-account-menu'); if (menu) menu.hidden = true;
  state.auth.menuOpen = false;
  const btn = $('#v3-account-button'); if (btn) btn.setAttribute('aria-expanded', 'false');
  const target = accountMenuReturnFocus || btn;
  accountMenuReturnFocus = null;
  if (restoreFocus && wasOpen && target && typeof target.focus === 'function') { try { target.focus({ preventScroll: true }); } catch { /* element gone */ } }
}
function toggleAccountMenu() { if (state.auth.menuOpen) closeAccountMenu({ restoreFocus: true }); else openAccountMenu(); }
function moveAccountMenuFocus(key) {
  const menu = $('#v3-account-menu'); if (!menu) return;
  const items = [...menu.querySelectorAll('[role="menuitem"]')].filter((item) => !item.disabled);
  if (!items.length) return;
  const current = items.indexOf(document.activeElement);
  let next = 0;
  if (key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length;
  else if (key === 'ArrowUp') next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
  else if (key === 'End') next = items.length - 1;
  try { items[next].focus({ preventScroll: true }); } catch { /* focus is best-effort */ }
}
function runAccountMenuAction(action) {
  closeAccountMenu({ restoreFocus: true });
  dispatchAuthAction(action);
}
function bindAccountUi() {
  const btn = $('#v3-account-button'); const gear = $('#v3-account-gear');
  if (btn && !btn.__shallAccountBound) {
    btn.__shallAccountBound = true;
    btn.addEventListener('click', () => toggleAccountMenu());
    btn.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && !state.auth.menuOpen) { event.preventDefault(); openAccountMenu(); }
    });
  }
  if (gear && !gear.__shallAccountBound) {
    gear.__shallAccountBound = true;
    gear.addEventListener('click', () => { closeAccountMenu({ restoreFocus: false }); openAccountSettings(); });
  }
  if (accountUiBound) return;
  accountUiBound = true;
  document.addEventListener('click', (event) => {
    if (!state.auth.menuOpen) return;
    const menu = $('#v3-account-menu'); const trigger = $('#v3-account-button');
    const target = event.target;
    if (menu && (menu === target || (typeof menu.contains === 'function' && menu.contains(target)))) return;
    if (trigger && (trigger === target || (typeof trigger.contains === 'function' && trigger.contains(target)))) return;
    closeAccountMenu();
  });
  window.addEventListener('resize', () => { if (state.auth.menuOpen) positionAccountMenu(); });
}
function ensureAccountUi() {
  const foot = accountFooterHost(); if (!foot) return;
  // The static shell still contains a legacy "Owner / O" placeholder. Remove
  // it before it can be read or shown; v3-style.css hides it until then.
  for (const el of [...foot.querySelectorAll('.avatar, .side-user')]) { try { el.remove(); } catch { /* ignore */ } }
  if (!$('#v3-account-button')) {
    const account = document.createElement('button');
    account.id = 'v3-account-button'; account.type = 'button'; account.className = 'account-button';
    account.setAttribute('aria-haspopup', 'menu'); account.setAttribute('aria-expanded', 'false'); account.setAttribute('aria-controls', 'v3-account-menu');
    foot.insertBefore(account, foot.firstChild);
  }
  if (!$('#v3-account-gear')) {
    const gear = document.createElement('button');
    gear.id = 'v3-account-gear'; gear.type = 'button'; gear.className = 'icon-btn account-gear';
    gear.title = 'Settings (⌘,)'; gear.setAttribute('aria-label', 'Open Settings — Account & Login'); gear.textContent = '⚙';
    const theme = $('#v3-theme-toggle');
    if (theme && theme.parentNode === foot) foot.insertBefore(gear, theme); else foot.appendChild(gear);
  }
  bindAccountUi();
  renderAccountFooter();
  renderAccountMenu();
}

// ---------------------------------------------------------------------------
// V6.4 §11 — Emergency controls (real /api/v1/emergency/stops routes).
// Reachable from the topbar (desktop + mobile), the account menu, the command
// palette and the active-stop banner. Every write goes through the runtime's
// authorized emergency API; this surface never claims a stop is confirmed or
// recorded when the runtime did not say so.
// ---------------------------------------------------------------------------
const EMERGENCY_SCOPE_LABELS = Object.freeze({ account: 'Account', workspace: 'Workspace', project: 'Project', agent: 'Agent', task: 'Task' });
const EMERGENCY_CONTROL_UI = Object.freeze([
  Object.freeze({
    id: 'stop_current_task', label: 'Stop Current Task', scopes: Object.freeze(['task']),
    summary: 'Stops one current task (task id = prompt run id or work item id). Freezes the task and its work item, cancels queued sibling prompts, requests cancellation of the running run, pauses attached goals and fences leases.',
    irreversible: 'Cancelled queued prompts and the running attempt cannot be restored by resume; fenced leases need a new lease token. Checkpoints are preserved but not re-run.',
  }),
  Object.freeze({
    id: 'stop_agent', label: 'Stop Agent', scopes: Object.freeze(['agent']),
    summary: 'Stops one agent: freezes the agent, cancels matched queued prompts, requests cancellation of its running prompts, pauses attached goals, fences leases, sets lifecycle status to paused and releases its assignments.',
    irreversible: 'Released assignments need manual reassignment. Resume restores only the agent lifecycle status — not cancelled prompts, paused goals, leases or assignments.',
  }),
  Object.freeze({
    id: 'pause_workspace', label: 'Pause Workspace', scopes: Object.freeze(['workspace']),
    summary: 'Pauses one workspace: freezes dispatch, requests cancellation of running prompts, keeps queued/waiting prompts queued, pauses all goals, fences/releases leases and preserves checkpoints.',
    irreversible: 'Running attempts cancelled by this stop stay cancelled and fenced leases need new tokens. Resume re-opens dispatch but does not requeue cancelled prompts or resume paused goals.',
  }),
  Object.freeze({
    id: 'pause_all_authorized_jobs', label: 'Pause All Authorized Jobs', scopes: Object.freeze(['account']),
    summary: 'Pauses every job this account may manage: freezes dispatch in each authorized workspace, requests cancellation of running prompts, keeps queued prompts queued, pauses goals and fences/releases leases.',
    irreversible: 'Cancelled running attempts and fenced leases stay that way after resume; paused goals need an explicit Goal resume. Account scope covers only workspaces this account can manage now.',
  }),
  Object.freeze({
    id: 'stop_paid_operations', label: 'Stop Paid Operations', scopes: Object.freeze(['account', 'workspace', 'project', 'agent']),
    summary: 'Stops paid operations in the chosen scope: freezes paid-only dispatch, cancels paid queued prompts, flags paid running prompts, pauses budgeted goals, fences paid leases, revokes in-scope spending authorizations and disables paid categories C–F. Free unmarked work may keep running.',
    irreversible: 'Revoked spending authorizations and disabled paid categories are never re-issued by resume. Paid work cancelled now needs a new explicit authorization and requeue.',
  }),
  Object.freeze({
    id: 'revoke_remote_access', label: 'Revoke Remote Access', scopes: Object.freeze(['account', 'workspace', 'project', 'agent']),
    summary: 'Revokes remote access in the chosen scope: revokes in-scope remote sessions and invalidates unused pairing codes. It does not freeze dispatch and does not touch prompts, leases or goals. This control is not resumable — re-pair to regain access.',
    irreversible: 'This stop cannot be resumed. Revoked sessions stay revoked and pairing codes stay invalid — new pairing is required. Local device execution and leases keep working (revoke the device separately to stop them).',
  }),
  Object.freeze({
    id: 'stop_all_managed_execution', label: 'Stop All Managed Execution', scopes: Object.freeze(['account', 'workspace', 'project', 'agent']),
    summary: 'Stops all managed execution in the chosen scope: freezes dispatch, cancels queued work, requests cancellation of running prompts, pauses goals, fences/releases leases, revokes in-scope spending authorizations and disables paid categories C–F.',
    irreversible: 'Cancelled work is not requeued by resume; leases, spending authorizations, paid categories and released assignments are not restored, and paused goals need a separate Goal resume.',
  }),
]);
const EMERGENCY_CONTROL_UI_BY_ID = Object.fromEntries(EMERGENCY_CONTROL_UI.map((control) => [control.id, control]));
let emergencyUiBound = false;

function emergencyControlMeta(control) { return EMERGENCY_CONTROL_UI_BY_ID[control] || null; }
function emergencyControlLabel(control, fallback) { return (emergencyControlMeta(control) || {}).label || fallback || control || 'Emergency stop'; }
function emergencyScopeTypeLabel(type) { return EMERGENCY_SCOPE_LABELS[type] || (type ? String(type) : 'Scope'); }
function emergencyScopeText(scope) {
  const type = scope && typeof scope === 'object' ? scope.type : null;
  if (!type) return 'scope not reported';
  if (type === 'account') return scope.id ? `Account ${scope.id}` : 'Signed-in account (authorized workspaces only)';
  return scope.id ? `${emergencyScopeTypeLabel(type)} ${scope.id}` : emergencyScopeTypeLabel(type);
}
function emergencyStatusLabel(status) {
  if (status === 'requested') return 'requested — awaiting confirmation';
  if (status === 'confirmed') return 'confirmed';
  if (status === 'resumed') return 'resumed';
  return status ? String(status) : 'unknown';
}
function emergencyStatusBadgeHtml(status) {
  const tone = status === 'confirmed' ? 'green' : status === 'requested' ? 'orange' : 'neutral';
  return `<span class="badge ${tone}">${esc(emergencyStatusLabel(status))}</span>`;
}

function emergencyState() {
  if (!state.emergency) {
    state.emergency = {
      stops: [], loaded: false, loading: false, reloadRequested: false, error: null, unavailable: false,
      includeResumed: false, lastLoadedAt: null,
      open: false, busy: null, notice: null, lastResult: null,
      draft: { control: '', scopeType: '', scopeId: '', reason: '' },
      confirmDraft: null, actionConfirm: null, audit: null, effects: null, pollTimer: null,
    };
  }
  return state.emergency;
}

function resetEmergencyState() {
  const e = state.emergency;
  if (e && e.pollTimer !== null && e.pollTimer !== undefined) { try { clearInterval(e.pollTimer); } catch { /* ignore */ } }
  state.emergency = null;
  const banner = $('#v3-emergency-banner');
  if (banner) { banner.hidden = true; banner.innerHTML = ''; }
  const trigger = $('#v3-emergency-open');
  if (trigger) trigger.disabled = true;
  const modal = $('#v3-modal'); const box = $('#v3-modal-box');
  try {
    if (modal && !modal.hidden && box && String(box.innerHTML || '').includes('data-emergency-surface')) closeModal();
  } catch { /* closing stale UI is best effort */ }
}

function emergencyActiveStops() {
  const e = state.emergency;
  if (!e) return [];
  return (e.stops || []).filter((stop) => stop && stop.status !== 'resumed' && (stop.active === true || stop.status === 'requested' || stop.status === 'confirmed'));
}

function emergencyServiceUsable(e = state.emergency) {
  return Boolean(e && authContentAllowed() && e.loaded && !e.error && !e.unavailable);
}

function emergencyErrorCode(error) {
  return (error && error.data && (error.data.code || error.data.error)) || (error && error.code) || '';
}
function emergencyPendingFromError(error) {
  const pending = error && error.data && error.data.details && error.data.details.pending;
  return Array.isArray(pending) ? pending : [];
}
function emergencyActionErrorMessage(error, { action = 'request' } = {}) {
  const status = Number((error && error.status) || 0);
  const code = emergencyErrorCode(error);
  const detail = (error && error.data && error.data.details) || {};
  if (code === 'auth/epoch-changed') return 'Session changed — the response was ignored.';
  if (status === 401) return `Sign in required — the runtime refused this ${action} (${code || 'not signed in'}).`;
  if (status === 423) return `Session locked — unlock before using emergency controls (${code || 'session/locked'}).`;
  if (status === 403) return `Not authorized for this ${action}${code ? ` — ${code}` : ''}. Choose a scope you are authorized to manage.`;
  if (status === 404) return `Not found${code ? ` — ${code}` : ''}. The target may be outside your authorized scope.`;
  if (code === 'emergency/stop-not-confirmed') {
    const pending = emergencyPendingFromError(error);
    const count = pending.length || (Array.isArray(detail.pending) ? detail.pending.length : 0);
    return `Stop is still requested — not confirmed. ${count || 'Some'} in-flight prompt run(s) have not acknowledged cancellation; confirm once they stop or explicitly acknowledge/force resume.`;
  }
  if (code === 'emergency/not-resumable') return 'This stop is not resumable — re-pair remote devices or issue new pairing codes to regain access.';
  if (code === 'emergency/idempotency-conflict') return 'This idempotency key was already used for a different control or scope. Go back and start a new request.';
  const message = (error && (error.message || error.error)) || code || 'request failed';
  if (status >= 500) return `The runtime failed (HTTP ${status}${code ? ` ${code}` : ''}). The outcome is unknown — refresh before retrying; reusing the same idempotency key is safe.`;
  if (!status) return `Could not reach the runtime (${message}). The outcome is unknown — refresh before retrying.`;
  return `The runtime rejected this ${action} (HTTP ${status}${code ? ` ${code}` : ''}): ${message}`;
}
function emergencyIdempotencyKey() {
  try { if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') return `ui-${crypto.randomUUID()}`; } catch { /* fall through */ }
  return `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function emergencyReportNotice(report, action) {
  if (!report || typeof report !== 'object') return { kind: 'warn', text: 'The runtime returned no stop report. Refresh to read the real state.' };
  const label = report.label || emergencyControlLabel(report.control);
  const pending = Array.isArray(report.pending) ? report.pending.length : 0;
  const irreversible = Array.isArray(report.irreversibleEffects) ? report.irreversibleEffects.length : 0;
  const checkpoints = Number(report.checkpoints && report.checkpoints.preserved) || 0;
  const goals = Array.isArray(report.goalsRequiringResume) ? report.goalsRequiringResume.length : 0;
  if (action === 'request') {
    if (report.idempotent === true) return { kind: 'info', text: `${label}: existing stop replayed with status ${report.status || 'unknown'} — no new effects were applied.` };
    if (report.status === 'confirmed') return { kind: 'ok', text: `${label}: confirmed — no in-flight target remained. ${irreversible} irreversible effect(s) recorded; ${checkpoints} checkpoint(s) preserved.` };
    if (report.status === 'requested') return { kind: 'warn', text: `${label}: requested — NOT confirmed yet. ${pending} in-flight prompt run(s) are pending; the runtime must acknowledge cancellation or the run must leave running before this is confirmed.` };
    return { kind: 'info', text: `${label}: runtime reported status ${String(report.status || 'unknown')}.` };
  }
  if (action === 'reconcile') {
    if (report.status === 'requested') return { kind: 'warn', text: `${label}: still requested — ${pending} in-flight prompt run(s) still pending. Not confirmed.` };
    if (report.status === 'confirmed') return { kind: 'ok', text: `${label}: confirmed — no pending in-flight target remains.` };
    return { kind: 'info', text: `${label}: status ${String(report.status || 'updated')}.` };
  }
  if (action === 'confirm') {
    return report.status === 'confirmed'
      ? { kind: 'ok', text: `${label}: confirmed — the runtime reports no pending in-flight target.` }
      : { kind: 'warn', text: `${label}: response status ${String(report.status || 'unknown')} — not confirmed.` };
  }
  if (action === 'acknowledge') {
    if (report.status === 'confirmed') return { kind: 'ok', text: `${label}: acknowledged by the runtime — stop is now confirmed.` };
    return { kind: 'warn', text: `${label}: acknowledged, but the stop is still requested — ${pending} pending target(s) remain.` };
  }
  if (action === 'resume') {
    if (report.status === 'resumed') {
      return { kind: 'ok', text: `${label}: resumed — this stop's dispatch freeze is lifted; other active stops may still block dispatch. Irreversible effects remain${goals ? `; ${goals} paused goal(s) still need an explicit Goal resume` : ''}.` };
    }
    return { kind: 'info', text: `${label}: resume returned status ${String(report.status || 'updated')}.` };
  }
  return { kind: 'info', text: `${label}: ${String(report.status || 'updated')}.` };
}

async function loadEmergencyStops({ includeResumed = undefined, silent = false } = {}) {
  const e = emergencyState();
  if (!authContentAllowed()) return e;
  if (e.loading) { e.reloadRequested = true; return e; }
  const wantResumed = includeResumed === undefined || includeResumed === null ? Boolean(e.includeResumed) : Boolean(includeResumed);
  e.loading = true;
  if (!silent) e.error = null;
  try {
    const data = await api(`/api/v1/emergency/stops?includeResumed=${wantResumed ? 'true' : 'false'}&limit=100`);
    if (state.emergency !== e || !authContentAllowed()) return e;
    e.stops = Array.isArray(data && data.stops) ? data.stops : [];
    e.includeResumed = data && typeof data.includeResumed === 'boolean' ? data.includeResumed : wantResumed;
    e.loaded = true; e.error = null; e.unavailable = false; e.lastLoadedAt = new Date().toISOString();
  } catch (error) {
    if (state.emergency !== e) return e;
    if (error && error.code === 'auth/epoch-changed') { e.loading = false; return e; }
    const status = Number((error && error.status) || 0);
    e.loaded = true;
    e.error = { status, code: emergencyErrorCode(error) || null, text: emergencyActionErrorMessage(error, { action: 'emergency status read' }) };
    e.unavailable = status === 404 || status === 405 || status === 501 || status === 0;
    if (status === 401 || status === 403 || status === 423) e.stops = [];
  } finally {
    if (state.emergency === e) {
      e.loading = false;
      renderEmergencyChrome();
      if (e.open) renderEmergencyPanelBody();
      if (e.reloadRequested) { e.reloadRequested = false; void loadEmergencyStops({ includeResumed: e.includeResumed, silent: true }); }
    }
  }
  return e;
}

function startEmergencyPolling() {
  const e = emergencyState();
  if (e.pollTimer !== null && e.pollTimer !== undefined) return;
  if (typeof setInterval !== 'function') return;
  // Active-stop banner freshness only; never fires while signed out/locked.
  e.pollTimer = setInterval(() => {
    const current = state.emergency;
    // Never poll while the dialog is open: a re-render must not wipe a form the
    // owner is filling in. The dialog refreshes explicitly after every action.
    if (!current || !authContentAllowed() || current.busy || current.loading || current.open) return;
    void loadEmergencyStops({ includeResumed: current.includeResumed, silent: true });
  }, 15000);
}

function renderEmergencyChrome() {
  const e = state.emergency;
  const trigger = $('#v3-emergency-open');
  if (trigger) {
    trigger.disabled = !authContentAllowed();
    trigger.setAttribute('aria-disabled', trigger.disabled ? 'true' : 'false');
  }
  const banner = $('#v3-emergency-banner');
  if (!banner) return;
  if (!e || !authContentAllowed()) { banner.hidden = true; banner.innerHTML = ''; return; }
  const active = emergencyActiveStops();
  if (!active.length) { banner.hidden = true; banner.innerHTML = ''; return; }
  const first = active[0];
  const pending = Array.isArray(first.pending) ? first.pending.length : 0;
  const detail = `${emergencyControlLabel(first.control, first.label)} · ${emergencyScopeText(first.scope)} · ${emergencyStatusLabel(first.status)}${pending ? ` · ${pending} pending` : ''}`;
  const more = active.length > 1 ? ` · +${active.length - 1} more active stop${active.length === 2 ? '' : 's'}` : '';
  banner.hidden = false;
  banner.innerHTML = `<span class="emergency-banner-glyph" aria-hidden="true">⛔</span><span class="emergency-banner-text"><strong>Emergency stop active</strong> — ${esc(detail)}${esc(more)}</span><button type="button" class="btn small danger" data-emergency-open="banner">Open emergency controls</button>`;
}

function handleEmergencyDocumentClick(event) {
  const target = event && event.target;
  if (!target || typeof target.closest !== 'function') return;
  const actionEl = target.closest('[data-emergency-action]');
  if (actionEl) {
    if (event.preventDefault) event.preventDefault();
    handleEmergencyPanelAction(actionEl.dataset.emergencyAction, actionEl.dataset.emergencyStop || null);
    return;
  }
  const openEl = target.closest('[data-emergency-open]');
  if (openEl) {
    if (event.preventDefault) event.preventDefault();
    openEmergencyPanel();
  }
}

function handleEmergencyDocumentChange(event) {
  const target = event && event.target;
  if (!target || !target.id || !state.emergency) return;
  const e = state.emergency;
  if (target.id === 'emergency-control') { emergencyControlChanged(); return; }
  if (target.id === 'emergency-scope-type') {
    const d = emergencyReadDraftFromForm();
    d.scopeId = ''; e.confirmDraft = null; e.notice = null;
    renderEmergencyPanelBody();
    return;
  }
  if (target.id === 'emergency-scope-id' || target.id === 'emergency-reason') {
    e.draft = emergencyReadDraftFromForm();
    if (e.confirmDraft) e.confirmDraft = null;
  }
}

function ensureEmergencyUi() {
  const controls = $('#v3-header .topbar-controls');
  if (controls && !$('#v3-emergency-open')) {
    const btn = document.createElement('button');
    btn.id = 'v3-emergency-open'; btn.type = 'button'; btn.className = 'emergency-trigger';
    btn.setAttribute('data-emergency-open', 'topbar');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-label', 'Open emergency controls');
    btn.setAttribute('title', 'Emergency controls — stop or pause work');
    btn.innerHTML = '<span aria-hidden="true">⛔</span><span class="emergency-trigger-label">Emergency</span>';
    if (controls.firstChild) controls.insertBefore(btn, controls.firstChild); else controls.appendChild(btn);
  }
  const main = $('#v3-main'); const view = $('#v3-view');
  if (main && view && !$('#v3-emergency-banner')) {
    const banner = document.createElement('div');
    banner.id = 'v3-emergency-banner'; banner.className = 'emergency-banner'; banner.hidden = true;
    banner.setAttribute('role', 'status'); banner.setAttribute('aria-live', 'polite');
    try { main.insertBefore(banner, view); } catch { main.appendChild(banner); }
  }
  if (!emergencyUiBound) {
    emergencyUiBound = true;
    document.addEventListener('click', handleEmergencyDocumentClick);
    document.addEventListener('change', handleEmergencyDocumentChange);
  }
  renderEmergencyChrome();
}

function emergencyDraftProblem(draft) {
  if (!draft || !draft.control) return 'Choose one of the seven emergency controls.';
  const meta = emergencyControlMeta(draft.control);
  if (!meta) return 'Choose a supported emergency control.';
  if (!meta.scopes.includes(draft.scopeType)) return `${meta.label} accepts only: ${meta.scopes.map(emergencyScopeTypeLabel).join(', ')}.`;
  if (draft.scopeType !== 'account' && !String(draft.scopeId || '').trim()) return `Enter the exact ${emergencyScopeTypeLabel(draft.scopeType)} id (scope target) for this control.`;
  if (String(draft.reason || '').length > 500) return 'Keep the reason to 500 characters or fewer.';
  return null;
}
function emergencyValidateRequest(input) {
  if (!input || typeof input.control !== 'string' || !input.control) return 'Choose one of the seven emergency controls.';
  const meta = emergencyControlMeta(input.control);
  if (!meta) return 'This control is not one of the supported emergency controls.';
  const scope = input.scope || {};
  if (!meta.scopes.includes(scope.type)) return `${meta.label} accepts only: ${meta.scopes.map(emergencyScopeTypeLabel).join(', ')}.`;
  if (scope.type !== 'account' && !(scope.id !== undefined && scope.id !== null && String(scope.id).trim())) return `Enter the exact ${emergencyScopeTypeLabel(scope.type)} id.`;
  if (input.reason !== undefined && input.reason !== null && String(input.reason).length > 500) return 'Keep the reason to 500 characters or fewer.';
  return null;
}
function emergencyScopeSuggestions(type) {
  if (type === 'workspace') return (state.workspaces || []).filter((w) => w && w.id).map((w) => ({ value: String(w.id), label: w.name || String(w.id) }));
  if (type === 'project') return (state.projects || []).filter((p) => p && p.id).map((p) => ({ value: String(p.id), label: p.name || String(p.id) }));
  if (type === 'task') return (state.projectRuns || []).filter((r) => r && r.id).slice(0, 50).map((r) => ({ value: String(r.id), label: r.title || String(r.id) }));
  return [];
}
function emergencyScopeHelpText(type) {
  if (type === 'account') return 'Account scope = only the signed-in account and every workspace it is authorized to manage. No id is needed.';
  if (type === 'workspace') return 'Enter the exact workspace id (workspaces currently loaded are suggested below).';
  if (type === 'project') return 'Enter the exact project id (projects loaded for this workspace are suggested below).';
  if (type === 'agent') return 'Enter the exact agent id. Agent scope requires manage access to a workspace in that agent’s organization.';
  if (type === 'task') return 'Enter a prompt run id or work item id. An engineer (execute permission) may stop a current task.';
  return 'Choose a control and one of its allowed scopes.';
}
function emergencyStopById(stopId) {
  const e = state.emergency;
  if (!e || !stopId) return null;
  const found = (e.stops || []).find((stop) => stop && stop.stopId === stopId);
  if (found) return found;
  if (e.lastResult && e.lastResult.stopId === stopId) return e.lastResult;
  return null;
}

function emergencyStopCardHtml(stop) {
  if (!stop) return '';
  const status = stop.status || 'unknown';
  const pending = Array.isArray(stop.pending) ? stop.pending : [];
  const irreversible = Array.isArray(stop.irreversibleEffects) ? stop.irreversibleEffects : [];
  const goals = Array.isArray(stop.goalsRequiringResume) ? stop.goalsRequiringResume : [];
  const label = stop.label || emergencyControlLabel(stop.control);
  const checkpoints = Number(stop.checkpoints && stop.checkpoints.preserved) || 0;
  const pendingIds = pending.slice(0, 8).map((item) => item && item.id).filter(Boolean);
  const pendingNote = pending.length
    ? `<div class="callout callout-warning"><strong>Requested — not confirmed.</strong> ${pending.length} in-flight prompt run(s) are pending: ${esc(pendingIds.join(', '))}${pending.length > pendingIds.length ? ` (+${pending.length - pendingIds.length} more)` : ''}. Only a runtime acknowledgement or the run leaving <code>running</code> confirms this stop.</div>`
    : '';
  const goalNote = goals.length
    ? `<div class="callout callout-warning"><strong>Goals still paused (${goals.length}).</strong> After the freeze is lifted, these goals need an explicit Goal resume: ${esc(goals.slice(0, 8).join(', '))}${goals.length > 8 ? '…' : ''}</div>`
    : '';
  const effectList = irreversible.length
    ? `<details class="emergency-details"><summary>Irreversible effects (${irreversible.length}) — these are not undone by resume</summary><ul class="emergency-effect-list">${irreversible.slice(0, 40).map((fx) => `<li><strong>${esc(fx.kind || 'effect')}</strong> ${esc(fx.id || '')} — ${esc(fx.effect || '')}${fx.reversal ? ` · reversal: <strong>${esc(fx.reversal)}</strong>` : ''}</li>`).join('')}</ul>${irreversible.length > 40 ? `<div class="muted small">+${irreversible.length - 40} more recorded effects (see the effects report).</div>` : ''}</details>`
    : '<div class="muted small">No irreversible effects recorded for this stop.</div>';
  const actions = [];
  if (stop.stopId) {
    if (status === 'requested' || status === 'confirmed') actions.push(`<button type="button" class="btn small" data-emergency-action="reconcile" data-emergency-stop="${esc(stop.stopId)}">Reconcile</button>`);
    if (status === 'requested') actions.push(`<button type="button" class="btn small" data-emergency-action="confirm" data-emergency-stop="${esc(stop.stopId)}">Confirm stop</button>`);
    if (status === 'requested' && pending.length) actions.push(`<button type="button" class="btn small" data-emergency-action="ack-open" data-emergency-stop="${esc(stop.stopId)}">Acknowledge runtime cancel…</button>`);
    if (stop.resumable !== false && status !== 'resumed') actions.push(`<button type="button" class="btn small danger" data-emergency-action="resume-open" data-emergency-stop="${esc(stop.stopId)}">Resume…</button>`);
    actions.push(`<button type="button" class="btn small ghost" data-emergency-action="audit" data-emergency-stop="${esc(stop.stopId)}">Audit trail</button>`);
    actions.push(`<button type="button" class="btn small ghost" data-emergency-action="effects" data-emergency-stop="${esc(stop.stopId)}">Effects report</button>`);
  }
  return `<article class="emergency-stop" data-emergency-stop-card="${esc(stop.stopId || '')}">
    <div class="emergency-stop-head"><strong>${esc(label)}</strong>${emergencyStatusBadgeHtml(status)}${stop.resumable === false ? '<span class="badge neutral">not resumable</span>' : ''}</div>
    <dl class="emergency-kv">
      <dt>Scope</dt><dd><strong>${esc(emergencyScopeText(stop.scope))}</strong></dd>
      <dt>Requested</dt><dd>${esc(fmtTime(stop.requestedAt) || 'time not reported')}</dd>
      ${stop.confirmedAt ? `<dt>Confirmed</dt><dd>${esc(fmtTime(stop.confirmedAt) || 'time not reported')}</dd>` : ''}
      ${stop.resumedAt ? `<dt>Resumed</dt><dd>${esc(fmtTime(stop.resumedAt) || 'time not reported')}${stop.resumeReason ? ` · ${esc(stop.resumeReason)}` : ''}</dd>` : ''}
      ${stop.reason ? `<dt>Reason</dt><dd>${esc(stop.reason)}</dd>` : ''}
      <dt>Checkpoints</dt><dd>${esc(checkpoints)} preserved</dd>
    </dl>
    ${pendingNote}${goalNote}
    ${effectList}
    ${actions.length ? `<div class="emergency-actions">${actions.join('')}</div>` : ''}
  </article>`;
}

function emergencyNoticeHtml() {
  const e = state.emergency; const notice = e && e.notice;
  if (!notice || !notice.text) return '';
  const cls = notice.kind === 'error' ? 'callout-error' : notice.kind === 'warn' ? 'callout-warning' : notice.kind === 'ok' ? 'callout-success' : '';
  return `<div class="callout ${cls} emergency-notice" role="${notice.kind === 'error' ? 'alert' : 'status'}" aria-live="polite"><div class="small">${esc(notice.text)}</div></div>`;
}

function emergencyServiceStateHtml() {
  const e = emergencyState();
  if (!authContentAllowed()) return '<div class="callout callout-warning" data-emergency-state="blocked">Sign in or unlock to use emergency controls. No request was sent.</div>';
  if (e.error) {
    const unavailable = e.unavailable === true;
    return `<div class="callout callout-error" role="alert" data-emergency-state="${unavailable ? 'unavailable' : 'error'}"><div class="callout-title">${unavailable ? 'Emergency service unavailable' : 'Emergency status unavailable'}</div><div class="small">${esc(e.error.text)}${unavailable ? ' No stop can be requested from this screen until the runtime exposes the authorized emergency API — nothing was sent.' : ''}</div></div>`;
  }
  if (e.loaded) return `<div class="muted small" data-emergency-state="ready">Emergency service ready · active-stop list last checked ${esc(fmtTime(e.lastLoadedAt) || 'just now')}.</div>`;
  if (e.loading) return '<div class="muted small" role="status">Checking the emergency service…</div>';
  return '<div class="muted small">Emergency service has not been checked yet. Refresh before relying on this screen.</div>';
}

function emergencyRequestFormHtml() {
  const e = emergencyState();
  const draft = e.draft || { control: '', scopeType: '', scopeId: '', reason: '' };
  const meta = emergencyControlMeta(draft.control);
  const scopes = meta ? meta.scopes : [];
  const scopeType = scopes.includes(draft.scopeType) ? draft.scopeType : (scopes[0] || '');
  const usable = emergencyServiceUsable(e);
  const suggestions = emergencyScopeSuggestions(scopeType);
  const controlOptions = '<option value="">Choose a control…</option>' + EMERGENCY_CONTROL_UI.map((control) => `<option value="${esc(control.id)}"${draft.control === control.id ? ' selected' : ''}>${esc(control.label)}</option>`).join('');
  const scopeOptions = scopes.length
    ? scopes.map((scope) => `<option value="${esc(scope)}"${scopeType === scope ? ' selected' : ''}>${esc(emergencyScopeTypeLabel(scope))}</option>`).join('')
    : '<option value="">Choose a control first</option>';
  return `<section class="emergency-section" aria-labelledby="emergency-request-heading">
    <h3 id="emergency-request-heading">New emergency stop</h3>
    <p class="muted small">All seven controls call the runtime's real authorized emergency routes. Choose exactly what should stop.</p>
    <div class="emergency-form-grid">
      <div class="form-row"><label for="emergency-control">Control</label><select class="select" id="emergency-control"${e.busy ? ' disabled' : ''}>${controlOptions}</select></div>
      <div class="form-row"><label for="emergency-scope-type">Scope</label><select class="select" id="emergency-scope-type"${scopes.length ? '' : ' disabled'}>${scopeOptions}</select></div>
    </div>
    <div class="form-row"><label for="emergency-scope-id">Scope target id ${scopeType === 'account' ? '(not required)' : ''}</label>
      <input class="input" id="emergency-scope-id" type="text" autocomplete="off" spellcheck="false" placeholder="${esc(scopeType === 'account' ? 'Leave empty — the runtime uses the signed-in account' : `Exact ${emergencyScopeTypeLabel(scopeType)} id`)}" value="${esc(scopeType === 'account' ? '' : draft.scopeId)}"${!scopeType || scopeType === 'account' ? ' disabled' : ''} />
      <datalist id="emergency-scope-ids">${suggestions.map((option) => `<option value="${esc(option.value)}">${esc(option.label)}</option>`).join('')}</datalist>
      <div class="muted small" id="emergency-scope-help">${esc(emergencyScopeHelpText(scopeType))}</div>
    </div>
    <div class="form-row"><label for="emergency-reason">Reason (optional, recorded in the emergency audit trail)</label><textarea class="input" id="emergency-reason" rows="2" maxlength="500">${esc(draft.reason || '')}</textarea></div>
    ${meta ? `<div class="callout"><div class="callout-title">What this control does — scope: ${esc(emergencyScopeTypeLabel(scopeType))}</div><div class="small">${esc(meta.summary)}</div><div class="small muted" style="margin-top:4px;">Allowed scopes: ${esc(meta.scopes.map(emergencyScopeTypeLabel).join(', '))}</div></div>` : '<div class="callout muted small">Select a control to see its exact scope and effects.</div>'}
    <div class="callout callout-warning"><div class="callout-title">Requested is not confirmed, and resume is not undo</div>
      <div class="small">A real stop is sent to the runtime and recorded in the emergency audit trail. While any in-flight prompt run has not acknowledged cancellation or left <code>running</code>, the stop stays <strong>requested</strong> — not confirmed. Resume only lifts the dispatch freeze and restores agent lifecycle status; cancelled or queued work, fenced or released leases, revoked spending authorizations or paid categories, revoked remote sessions or pairing codes, released assignments and paused goals are <strong>not</strong> restored.</div>
      <div class="small" style="margin-top:4px;">${esc(meta ? meta.irreversible : 'Irreversible effects depend on the control and scope.')}</div>
    </div>
    <div class="form-actions"><button type="button" class="btn danger" id="emergency-review" data-emergency-action="review"${usable && !e.busy ? '' : ' disabled aria-disabled="true"'}>Review stop request…</button></div>
  </section>`;
}

function emergencyReviewHtml() {
  const e = emergencyState(); const draft = e.confirmDraft;
  if (!draft) return '';
  const meta = emergencyControlMeta(draft.control); if (!meta) return '';
  return `<section class="emergency-section" aria-labelledby="emergency-confirm-heading">
    <h3 id="emergency-confirm-heading">Confirm emergency stop</h3>
    <p class="small">You are about to send this stop to the local runtime. It is recorded in the emergency audit trail.</p>
    <dl class="emergency-confirm-list">
      <div><dt>Control</dt><dd><strong>${esc(meta.label)}</strong></dd></div>
      <div><dt>Scope</dt><dd><strong>${esc(emergencyScopeText(draft.scope))}</strong></dd></div>
      <div><dt>Reason</dt><dd>${esc(draft.reason || 'No reason provided')}</dd></div>
    </dl>
    <div class="callout"><div class="callout-title">What will happen</div><div class="small">${esc(meta.summary)}</div></div>
    <div class="callout callout-warning" role="alert"><div class="callout-title">This is real. Some effects cannot be reversed.</div><div class="small">${esc(meta.irreversible)}</div>
      <div class="small" style="margin-top:4px;">Resume only lifts the freeze (and restores agent lifecycle status). It does not undo the effects above or resume paused goals. Requested ≠ confirmed — the response reports the true status and any pending work.</div></div>
    <div class="form-actions"><button type="button" class="btn" data-emergency-action="back">Back</button><button type="button" class="btn danger" id="emergency-request-confirm" data-emergency-action="request"${e.busy ? ' disabled' : ''}>${e.busy ? 'Requesting stop…' : 'Confirm and request this stop'}</button></div>
  </section>`;
}

function emergencyActionConfirmHtml() {
  const e = emergencyState(); const ac = e.actionConfirm; if (!ac) return '';
  const stop = emergencyStopById(ac.stopId);
  const notice = emergencyNoticeHtml();
  if (!stop) {
    return `<div class="emergency-panel" data-emergency-surface="1"><h2 id="v3-modal-title">Emergency controls</h2>${notice}<div class="callout callout-error">Stop ${esc(ac.stopId || '')} is not in the current list. Go back, refresh, then try again.</div><div class="form-actions"><button type="button" class="btn" data-emergency-action="action-cancel">Back</button><button type="button" class="btn ghost" data-emergency-action="close">Close</button></div></div>`;
  }
  const label = stop.label || emergencyControlLabel(stop.control);
  const pending = Array.isArray(stop.pending) ? stop.pending : [];
  const irreversible = Array.isArray(stop.irreversibleEffects) ? stop.irreversibleEffects : [];
  const goals = Array.isArray(stop.goalsRequiringResume) ? stop.goalsRequiringResume : [];
  if (ac.type === 'ack') {
    return `<div class="emergency-panel" data-emergency-surface="1">
      <h2 id="v3-modal-title">Acknowledge runtime cancellation</h2>
      ${notice}
      <p class="small">${esc(label)} · ${esc(emergencyScopeText(stop.scope))} · ${esc(emergencyStatusLabel(stop.status))}</p>
      <div class="callout callout-warning" role="alert"><div class="callout-title">Runtime acknowledgement only — not a cancel button</div>
        <div class="small">Send this only when this execution host has actually observed the cancel flag for the pending work. It records that observation and may move the stop from requested to confirmed. It does not cancel anything itself; the runtime cannot prove a worker saw the flag beyond this record.</div></div>
      <div class="small">Pending in-flight prompt runs (${pending.length}): ${esc(pending.map((item) => item && item.id).filter(Boolean).join(', ') || 'none')}</div>
      <div class="form-row"><label for="emergency-action-note">Note (optional, recorded in the audit trail)</label><textarea class="input" id="emergency-action-note" rows="2" maxlength="300"></textarea></div>
      <label class="emergency-check"><input type="checkbox" id="emergency-action-agree" /> The execution host observed the cancel flag for the pending work.</label>
      <div class="form-actions"><button type="button" class="btn" data-emergency-action="action-cancel">Back</button><button type="button" class="btn danger" id="emergency-action-confirm" data-emergency-action="action-confirm"${e.busy ? ' disabled' : ''}>${e.busy ? 'Recording acknowledgement…' : 'Acknowledge pending cancellation'}</button></div>
    </div>`;
  }
  const requested = stop.status === 'requested' || pending.length > 0;
  return `<div class="emergency-panel" data-emergency-surface="1">
    <h2 id="v3-modal-title">Resume emergency stop</h2>
    ${notice}
    <p class="small">${esc(label)} · ${esc(emergencyScopeText(stop.scope))} · ${esc(emergencyStatusLabel(stop.status))}</p>
    <div class="callout callout-warning" role="alert"><div class="callout-title">Resume does not undo the stop</div>
      <div class="small">Resume only lifts this stop's dispatch freeze (and restores agent lifecycle status where applicable). Cancelled or removed queued work is not requeued; fenced or released leases need new tokens; revoked spending authorizations, paid categories, remote sessions or pairing codes, released assignments and paused goals are <strong>not</strong> restored. ${goals.length ? `Goals still paused (${goals.length}) need a separate explicit Goal resume after the freeze is lifted.` : ''}</div>
      <div class="small" style="margin-top:4px;">${irreversible.length ? `${irreversible.length} irreversible effect(s) are recorded for this stop and will remain.` : 'No irreversible effects are recorded for this stop.'}</div></div>
    ${requested ? `<div class="callout callout-warning"><div class="callout-title">Still requested — awaiting confirmation</div><div class="small">${pending.length} in-flight prompt run(s) have not confirmed cancellation. Resuming now requires the explicit force option below and may leave work running without a dispatch freeze.</div></div>` : ''}
    <div class="form-row"><label for="emergency-action-reason">Reason (optional, recorded in the audit trail)</label><textarea class="input" id="emergency-action-reason" rows="2" maxlength="300"></textarea></div>
    ${requested ? '<label class="emergency-check"><input type="checkbox" id="emergency-force" /> Force resume while the stop is still requested (in-flight work has not confirmed cancellation).</label>' : ''}
    <label class="emergency-check"><input type="checkbox" id="emergency-action-agree" /> I understand resume only lifts the freeze and does not reverse irreversible effects or resume paused goals.</label>
    <div class="form-actions"><button type="button" class="btn" data-emergency-action="action-cancel">Back</button><button type="button" class="btn danger" id="emergency-action-confirm" data-emergency-action="action-confirm"${e.busy ? ' disabled' : ''}>${e.busy ? 'Resuming…' : 'Resume this stop'}</button></div>
  </div>`;
}

function emergencyAuditHtml() {
  const e = state.emergency; const audit = e.audit; if (!audit) return '';
  const head = `<div class="emergency-section-head"><h3 id="emergency-audit-heading">Audit trail — ${esc(audit.stopId)}</h3><button type="button" class="btn small ghost" data-emergency-action="audit-close">Hide audit</button></div>`;
  if (audit.loading) return `<section class="emergency-section" aria-labelledby="emergency-audit-heading">${head}<div class="muted small" role="status">Loading the append-only audit trail…</div></section>`;
  if (audit.error) return `<section class="emergency-section" aria-labelledby="emergency-audit-heading">${head}<div class="callout callout-error">${esc(audit.error)}</div></section>`;
  const events = Array.isArray(audit.events) ? audit.events : [];
  return `<section class="emergency-section" aria-labelledby="emergency-audit-heading">${head}
    <p class="muted small">Append-only per-stop events from GET /api/v1/emergency/stops/:id/audit. Each event is also mirrored to the runtime audit log as <code>emergency.*</code>.</p>
    ${events.length ? `<ol class="emergency-event-list">${events.map((event) => `<li><span class="badge neutral">#${esc(event.seq)}</span> <strong>${esc(event.event)}</strong> <span class="muted small">${esc(fmtTime(event.at) || '')}</span></li>`).join('')}</ol>` : '<div class="muted small">No audit events recorded.</div>'}
  </section>`;
}

function emergencyEffectsHtml() {
  const e = state.emergency; const effects = e.effects; if (!effects) return '';
  const head = '<div class="emergency-section-head"><h3 id="emergency-effects-heading">Effects report</h3><button type="button" class="btn small ghost" data-emergency-action="effects-close">Hide effects</button></div>';
  if (effects.loading) return `<section class="emergency-section" aria-labelledby="emergency-effects-heading">${head}<div class="muted small" role="status">Loading the aggregate effects report…</div></section>`;
  if (effects.error) return `<section class="emergency-section" aria-labelledby="emergency-effects-heading">${head}<div class="callout callout-error">${esc(effects.error)}</div></section>`;
  const data = effects.data || {};
  const list = Array.isArray(data.irreversibleEffects) ? data.irreversibleEffects : [];
  return `<section class="emergency-section" aria-labelledby="emergency-effects-heading">${head}
    <p class="muted small">Aggregate irreversible effects across visible stops (includeResumed=true): ${esc(data.stopCount ?? 0)} stop(s), ${esc(data.irreversibleCount ?? list.length)} irreversible effect(s), ${esc(data.checkpoints && data.checkpoints.preserved !== undefined ? data.checkpoints.preserved : 0)} checkpoint(s) preserved. Resume does not undo these.</p>
    ${list.length ? `<ul class="emergency-effect-list">${list.slice(0, 60).map((fx) => `<li><strong>${esc(emergencyControlLabel(fx.control))}</strong> · ${esc(emergencyScopeText(fx.scope))} · ${esc(fx.kind || 'effect')} ${esc(fx.id || '')} — ${esc(fx.effect || '')}${fx.reversal ? ` · reversal: ${esc(fx.reversal)}` : ''}</li>`).join('')}</ul>` : '<div class="muted small">No irreversible effects recorded for visible stops.</div>'}
  </section>`;
}

function emergencyPanelHtml() {
  const e = emergencyState();
  if (e.actionConfirm) return emergencyActionConfirmHtml();
  const active = emergencyActiveStops();
  const include = e.includeResumed === true;
  const shown = include ? (Array.isArray(e.stops) ? e.stops : []) : active;
  const activeRows = shown.map((stop) => emergencyStopCardHtml(stop)).join('');
  const shownStops = activeRows || (e.loading && !e.loaded ? '<div class="muted small">Loading active stops…</div>' : '<div class="muted small">No active emergency stops.</div>');
  const lastInList = e.lastResult && active.some((stop) => stop && stop.stopId === e.lastResult.stopId);
  const lastReport = e.lastResult && !lastInList ? `<section class="emergency-section" aria-labelledby="emergency-last-heading"><h3 id="emergency-last-heading">Last stop report</h3>${emergencyStopCardHtml(e.lastResult)}</section>` : '';
  return `<div class="emergency-panel" data-emergency-surface="1">
    <h2 id="v3-modal-title">Emergency controls</h2>
    <p>Real runtime stops for this account. Requested ≠ confirmed; resume is not undo. Every request is recorded in the emergency audit trail.</p>
    ${emergencyServiceStateHtml()}
    ${emergencyNoticeHtml()}
    <section class="emergency-section" aria-labelledby="emergency-active-heading">
      <div class="emergency-section-head"><h3 id="emergency-active-heading">Active stops (${active.length})</h3>
        <button type="button" class="btn small ghost" data-emergency-action="refresh">Refresh</button>
        <button type="button" class="btn small ghost" data-emergency-action="toggle-history" aria-pressed="${include ? 'true' : 'false'}">${include ? 'Show active only' : 'Show resumed history'}</button>
      </div>
      <div class="muted small">${include ? `Showing active and resumed history (${shown.length} stop(s)). A resumed stop means the freeze was lifted; irreversible effects remain recorded.` : 'From GET /api/v1/emergency/stops?includeResumed=false — active (requested or confirmed) stops only.'}</div>
      ${shownStops}
    </section>
    ${e.confirmDraft ? emergencyReviewHtml() : emergencyRequestFormHtml()}
    ${lastReport}
    ${emergencyAuditHtml()}
    ${emergencyEffectsHtml()}
    <div class="form-actions emergency-footer"><button type="button" class="btn ghost" data-emergency-action="close">Close</button></div>
  </div>`;
}

function renderEmergencyPanelBody() {
  const e = state.emergency; const box = $('#v3-modal-box');
  if (!e || !e.open || !box) return;
  let focusedId = null;
  try { focusedId = document.activeElement && document.activeElement.id ? document.activeElement.id : null; } catch { focusedId = null; }
  box.innerHTML = emergencyPanelHtml();
  let restored = false;
  if (focusedId) {
    try { const next = document.getElementById(focusedId); if (next && typeof next.focus === 'function') { next.focus({ preventScroll: true }); restored = true; } } catch { restored = false; }
  }
  // Keep keyboard focus inside the dialog even when the focused button was
  // replaced by a state change (e.g. form → review step). The box has
  // tabindex="-1" and the existing modal Tab trap listens on #v3-modal.
  if (!restored) { try { box.focus({ preventScroll: true }); } catch { /* focus is best effort */ } }
}

function openEmergencyPanel() {
  if (!authContentAllowed()) { toast('Sign in or unlock before using emergency controls.'); return; }
  const e = emergencyState();
  if (e.open) return;
  e.open = true; e.notice = null; e.confirmDraft = null; e.actionConfirm = null; e.audit = null; e.effects = null; e.lastResult = null;
  if (!e.draft || typeof e.draft !== 'object') e.draft = { control: '', scopeType: '', scopeId: '', reason: '' };
  const modal = $('#v3-modal'); if (!modal) return;
  openModal(emergencyPanelHtml(), { wide: true });
  state.modalCleanup = () => {
    const s = state.emergency;
    if (s) { s.open = false; s.confirmDraft = null; s.actionConfirm = null; s.audit = null; s.effects = null; }
  };
  const loading = loadEmergencyStops({ includeResumed: e.includeResumed === true });
  if (e.open) renderEmergencyPanelBody();
  void loading;
}

function emergencyReadDraftFromForm() {
  const valueOf = (selector, fallback = '') => { const el = $(selector); return el && typeof el.value === 'string' ? el.value : fallback; };
  return { control: valueOf('#emergency-control'), scopeType: valueOf('#emergency-scope-type'), scopeId: valueOf('#emergency-scope-id').trim(), reason: valueOf('#emergency-reason').trim() };
}
function emergencyControlChanged() {
  const e = emergencyState();
  const draft = emergencyReadDraftFromForm();
  const meta = emergencyControlMeta(draft.control);
  draft.scopeType = meta ? meta.scopes[0] : '';
  draft.scopeId = '';
  e.draft = draft; e.confirmDraft = null; e.notice = null;
  renderEmergencyPanelBody();
}
function emergencyReviewRequested() {
  const e = emergencyState();
  if (e.busy) return;
  if (!emergencyServiceUsable(e)) {
    e.notice = { kind: 'error', text: e.error ? e.error.text : 'Emergency controls are not available until the runtime answers. Refresh first.' };
    renderEmergencyPanelBody();
    return;
  }
  const draft = emergencyReadDraftFromForm();
  e.draft = draft;
  const problem = emergencyDraftProblem({ ...draft, scopeType: draft.scopeType, scopeId: draft.scopeId });
  if (problem) { e.notice = { kind: 'error', text: problem }; renderEmergencyPanelBody(); return; }
  const scope = { type: draft.scopeType };
  if (draft.scopeType !== 'account') scope.id = draft.scopeId;
  e.confirmDraft = { control: draft.control, scope, reason: draft.reason || undefined, idempotencyKey: emergencyIdempotencyKey() };
  e.notice = null;
  renderEmergencyPanelBody();
  try { const confirm = $('#emergency-request-confirm'); if (confirm && typeof confirm.focus === 'function') confirm.focus({ preventScroll: true }); } catch { /* focus is best effort */ }
}

async function submitEmergencyStop(input) {
  const e = emergencyState();
  if (e.busy) return null;
  if (!authContentAllowed()) { e.notice = { kind: 'error', text: 'Sign in or unlock before requesting an emergency stop. No request was sent.' }; if (e.open) renderEmergencyPanelBody(); return null; }
  if (!emergencyServiceUsable(e)) {
    e.notice = { kind: 'error', text: e.error ? e.error.text : 'Emergency controls are unavailable until the runtime answers. No request was sent.' };
    if (e.open) renderEmergencyPanelBody();
    return null;
  }
  const scope = input && input.scope && typeof input.scope === 'object' ? { type: input.scope.type, ...(input.scope.id !== undefined && input.scope.id !== null && String(input.scope.id).trim() ? { id: String(input.scope.id).trim() } : {}) } : { type: input && input.scopeType };
  const reason = input && input.reason !== undefined && input.reason !== null ? String(input.reason).trim() : '';
  const problem = emergencyValidateRequest({ control: input && input.control, scope, reason: reason || undefined });
  if (problem) { e.notice = { kind: 'error', text: problem }; if (e.open) renderEmergencyPanelBody(); return null; }
  const body = { control: input.control, scope };
  if (reason) body.reason = reason;
  if (input.idempotencyKey) body.idempotencyKey = String(input.idempotencyKey);
  e.busy = 'request'; e.notice = { kind: 'info', text: 'Requesting stop from the runtime…' };
  if (e.open) renderEmergencyPanelBody();
  try {
    const report = await api('/api/v1/emergency/stops', { method: 'POST', body: JSON.stringify(body) });
    if (state.emergency !== e) return report;
    if (!authContentAllowed()) return report;
    e.lastResult = report; e.confirmDraft = null;
    e.notice = emergencyReportNotice(report, 'request');
    await loadEmergencyStops({ includeResumed: e.includeResumed, silent: true });
    return report;
  } catch (error) {
    if (state.emergency !== e) return null;
    if (error && error.code === 'auth/epoch-changed') return null;
    e.notice = { kind: 'error', text: emergencyActionErrorMessage(error, { action: 'stop request' }), code: emergencyErrorCode(error) || null };
    return null;
  } finally {
    if (state.emergency === e) {
      e.busy = null; renderEmergencyChrome();
      if (e.open) renderEmergencyPanelBody();
    }
  }
}

async function emergencyStopAction(stopId, action, label, body, mapper) {
  const e = emergencyState();
  if (e.busy) return null;
  if (!authContentAllowed()) { e.notice = { kind: 'error', text: 'Sign in or unlock before using emergency controls. No request was sent.' }; if (e.open) renderEmergencyPanelBody(); return null; }
  if (!stopId) return null;
  if (!emergencyServiceUsable(e)) {
    e.notice = { kind: 'error', text: e.error ? e.error.text : 'Emergency controls are unavailable until the runtime answers. No request was sent.' };
    if (e.open) renderEmergencyPanelBody();
    return null;
  }
  e.busy = `${action}:${stopId}`; e.notice = { kind: 'info', text: label };
  if (e.open) renderEmergencyPanelBody();
  try {
    const report = await api(`/api/v1/emergency/stops/${encodeURIComponent(stopId)}/${action}`, { method: 'POST', body: JSON.stringify(body || {}) });
    if (state.emergency !== e) return report;
    if (!authContentAllowed()) return report;
    e.lastResult = report;
    e.notice = mapper(report);
    await loadEmergencyStops({ includeResumed: e.includeResumed, silent: true });
    return report;
  } catch (error) {
    if (state.emergency !== e) return null;
    if (error && error.code === 'auth/epoch-changed') return null;
    e.notice = { kind: 'error', text: emergencyActionErrorMessage(error, { action }), code: emergencyErrorCode(error) || null };
    return null;
  } finally {
    if (state.emergency === e) { e.busy = null; renderEmergencyChrome(); if (e.open) renderEmergencyPanelBody(); }
  }
}

function reconcileEmergencyStop(stopId) {
  return emergencyStopAction(stopId, 'reconcile', 'Recomputing pending targets from the runtime…', {}, (report) => emergencyReportNotice(report, 'reconcile'));
}
function confirmEmergencyStop(stopId) {
  return emergencyStopAction(stopId, 'confirm', 'Asking the runtime to confirm this stop…', {}, (report) => emergencyReportNotice(report, 'confirm'));
}

async function acknowledgeEmergencyStop(stopId, { agree = false, note = '', promptRunId = null } = {}) {
  const e = emergencyState();
  if (!agree) {
    e.notice = { kind: 'error', text: 'Acknowledge only when the execution host has actually observed the cancel flag — tick the confirmation checkbox first.' };
    if (e.open) renderEmergencyPanelBody();
    return null;
  }
  const body = promptRunId ? { promptRunId } : { ack: true };
  if (note && String(note).trim()) body.note = String(note).trim().slice(0, 300);
  const report = await emergencyStopAction(stopId, 'acknowledge', 'Recording the runtime acknowledgement…', body, (r) => emergencyReportNotice(r, 'acknowledge'));
  if (report && state.emergency) state.emergency.actionConfirm = null;
  if (report && state.emergency && state.emergency.open) renderEmergencyPanelBody();
  return report;
}

async function resumeEmergencyStop(stopId, { reason = '', force = false, agree = false } = {}) {
  const e = emergencyState();
  if (!agree) {
    e.notice = { kind: 'error', text: 'Confirm that you understand resume only lifts the freeze and does not reverse irreversible effects or resume paused goals.' };
    if (e.open) renderEmergencyPanelBody();
    return null;
  }
  const stop = emergencyStopById(stopId);
  if (stop && stop.resumable === false) {
    e.notice = { kind: 'error', text: 'This stop is not resumable — re-pair remote devices or issue new pairing codes. Resume was not sent.' };
    if (e.open) renderEmergencyPanelBody();
    return null;
  }
  const body = {};
  if (reason && String(reason).trim()) body.reason = String(reason).trim().slice(0, 300);
  if (force === true) body.force = true;
  const report = await emergencyStopAction(stopId, 'resume', force ? 'Force-resuming the stop (freeze lift only)…' : 'Resuming the stop (freeze lift only)…', body, (r) => emergencyReportNotice(r, 'resume'));
  if (report && state.emergency) { state.emergency.actionConfirm = null; state.emergency.confirmDraft = null; }
  if (report && state.emergency && state.emergency.open) renderEmergencyPanelBody();
  return report;
}

async function loadEmergencyAudit(stopId) {
  const e = emergencyState(); if (!stopId) return null;
  e.audit = { stopId, loading: true, events: [], error: null };
  if (e.open) renderEmergencyPanelBody();
  try {
    const data = await api(`/api/v1/emergency/stops/${encodeURIComponent(stopId)}/audit`);
    if (state.emergency !== e) return null;
    e.audit = { stopId, loading: false, events: Array.isArray(data && data.events) ? data.events : [], error: null };
    return data;
  } catch (error) {
    if (state.emergency !== e) return null;
    e.audit = { stopId, loading: false, events: [], error: emergencyActionErrorMessage(error, { action: 'audit read' }) };
    return null;
  } finally {
    if (state.emergency === e && e.open) renderEmergencyPanelBody();
  }
}

async function loadEmergencyEffects() {
  const e = emergencyState();
  e.effects = { loading: true, data: null, error: null };
  if (e.open) renderEmergencyPanelBody();
  try {
    const data = await api('/api/v1/emergency/effects?includeResumed=true&limit=100');
    if (state.emergency !== e) return null;
    e.effects = { loading: false, data, error: null };
    return data;
  } catch (error) {
    if (state.emergency !== e) return null;
    e.effects = { loading: false, data: null, error: emergencyActionErrorMessage(error, { action: 'effects read' }) };
    return null;
  } finally {
    if (state.emergency === e && e.open) renderEmergencyPanelBody();
  }
}

function toggleEmergencyHistory() {
  const e = emergencyState();
  e.includeResumed = !e.includeResumed; e.notice = null;
  void loadEmergencyStops({ includeResumed: e.includeResumed });
}

function handleEmergencyPanelAction(action, stopId) {
  const e = state.emergency;
  if (!e || !e.open) return;
  if (e.busy && action !== 'close') return;
  if (action === 'close') { closeModal(); return; }
  if (action === 'refresh') { e.notice = null; void loadEmergencyStops({ includeResumed: e.includeResumed }); return; }
  if (action === 'toggle-history') { toggleEmergencyHistory(); return; }
  if (action === 'review') { emergencyReviewRequested(); return; }
  if (action === 'back') { e.confirmDraft = null; e.notice = null; renderEmergencyPanelBody(); return; }
  if (action === 'request') { if (e.confirmDraft) void submitEmergencyStop(e.confirmDraft); return; }
  if (action === 'reconcile') { void reconcileEmergencyStop(stopId); return; }
  if (action === 'confirm') { void confirmEmergencyStop(stopId); return; }
  if (action === 'ack-open') { e.actionConfirm = { type: 'ack', stopId }; e.notice = null; renderEmergencyPanelBody(); return; }
  if (action === 'resume-open') { e.actionConfirm = { type: 'resume', stopId }; e.notice = null; renderEmergencyPanelBody(); return; }
  if (action === 'action-cancel') { e.actionConfirm = null; e.notice = null; renderEmergencyPanelBody(); return; }
  if (action === 'action-confirm') {
    const ac = e.actionConfirm; if (!ac) return;
    const agreeEl = $('#emergency-action-agree'); const agree = Boolean(agreeEl && agreeEl.checked);
    if (ac.type === 'ack') {
      const noteEl = $('#emergency-action-note'); const note = noteEl && typeof noteEl.value === 'string' ? noteEl.value : '';
      void acknowledgeEmergencyStop(ac.stopId, { agree, note });
    } else {
      const reasonEl = $('#emergency-action-reason'); const reason = reasonEl && typeof reasonEl.value === 'string' ? reasonEl.value : '';
      const forceEl = $('#emergency-force'); const force = Boolean(forceEl && forceEl.checked);
      void resumeEmergencyStop(ac.stopId, { reason, force, agree });
    }
    return;
  }
  if (action === 'audit') { void loadEmergencyAudit(stopId); return; }
  if (action === 'audit-close') { e.audit = null; renderEmergencyPanelBody(); return; }
  if (action === 'effects') { void loadEmergencyEffects(); return; }
  if (action === 'effects-close') { e.effects = null; renderEmergencyPanelBody(); return; }
}

// --- Account & Login surfaces
function authVerificationBadgesHtml(user, { detail = false } = {}) {
  const badges = [];
  if (user.emailVerified === true) badges.push('<span class="badge green">Email verified</span>');
  else if (user.emailVerifiedKnown === true) badges.push('<span class="badge orange">Email not verified</span>');
  else if (detail || !user.identityVerifiedAt) badges.push('<span class="badge orange">Email verification not reported</span>');
  if (user.identityVerifiedAt) badges.push('<span class="badge green">Identity verified</span>');
  return badges.join(' ');
}
function accountIdentityHtml(user) {
  const name = user.name || user.email || 'Google account';
  const verified = authVerificationBadgesHtml(user, { detail: true });
  return `<div class="account-identity">
    <span class="account-identity-icon" aria-hidden="true">${AUTH_USER_ICON}</span>
    <div class="account-identity-copy">
      <strong dir="auto">${esc(name)}</strong>
      ${user.email ? `<div dir="auto">${esc(user.email)} ${verified}</div>` : `<div>${verified}</div>`}
      <div class="muted small">Sign-in method: ${esc(signInMethodLabel(user.method))}${user.identityVerifiedAt ? ` · verified ${esc(fmtTime(user.identityVerifiedAt))}` : ''}</div>
    </div>
  </div>`;
}
function accountSettingsHtml() {
  const a = state.auth;
  const notice = accountNoticeHtml();
  if (a.phase === 'signed_in' && a.user) {
    const s = a.session || {};
    const policyText = accountPolicyText(a.policy) || 'Not reported by this runtime';
    const signedIn = fmtTime(s.createdAt || s.issuedAt || s.authenticatedAt) || 'Not reported';
    const lastReauth = fmtTime(s.lastReauthAt || s.reauthenticatedAt) || 'Not reported';
    const expiry = fmtTime(s.expiresAt || s.absoluteExpiresAt) || 'Not reported';
    const idleExpiry = fmtTime(s.idleExpiresAt || s.idle_expires_at) || 'Not reported';
    const lastSeen = fmtTime(s.lastSeenAt || s.lastUsedAt || s.last_seen_at) || 'Not reported';
    const autoValue = String(autoLockMinutes());
    return `<h3 id="v3-account-settings-title">Account &amp; Login</h3>
      ${accountIdentityHtml(a.user)}
      <div class="account-facts">
        <div><span class="muted">Session</span><br><strong>${s.id ? '…' + esc(String(s.id).slice(-8)) : 'Active in this browser'}</strong>${s.channel ? ` <span class="badge neutral">${esc(String(s.channel))}</span>` : ''}</div>
        <div><span class="muted">Signed in</span><br><strong>${esc(signedIn)}</strong></div>
        <div><span class="muted">Last active</span><br><strong>${esc(lastSeen)}</strong></div>
        <div><span class="muted">Idle expiry</span><br><strong>${esc(idleExpiry)}</strong></div>
        <div><span class="muted">Last re-authentication</span><br><strong>${esc(lastReauth)}</strong></div>
        <div><span class="muted">Session expiry</span><br><strong>${esc(expiry)}</strong></div>
        <div><span class="muted">Server session policy</span><br><strong>${esc(policyText)}</strong></div>
      </div>
      <div class="row account-actions">
        <button type="button" class="btn" data-auth-action="reauth">Re-authenticate with Google</button>
        <button type="button" class="btn" data-auth-action="lock">Lock Shall</button>
        <button type="button" class="btn" data-auth-action="sessions">Manage sessions &amp; devices</button>
        <button type="button" class="btn" data-auth-action="switch-account">Switch account</button>
        <button type="button" class="btn" data-auth-action="add-account">Add Google account</button>
      </div>
      <div class="form-row account-lock-policy">
        <label for="v3-auto-lock">Auto-lock this browser after inactivity</label>
        <select class="select" id="v3-auto-lock">${AUTH_AUTO_LOCK_OPTIONS.map(([value, label]) => `<option value="${value}"${value === autoValue ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>
        <div class="muted small">Local screen lock only: after inactivity this browser hides the workspace and asks for Google re-authentication. It does not end the server session or sign out other devices. The server session policy above is shown only when the runtime reports it.</div>
      </div>
      <div class="account-signout">
        <h4>Sign out</h4>
        <p class="muted small"><strong>Sign out here</strong> ends this browser's session and clears local drafts for this browser; other browsers and devices stay signed in. <strong>Sign out everywhere</strong> ends every active session for this account on all browsers and devices when this runtime supports it (otherwise only this browser is signed out and Shall says so) — you will need to sign in again on each device. Work saved to your account is not deleted in either case.</p>
        <div class="row"><button type="button" class="btn" data-auth-action="sign-out-here">Sign out here</button><button type="button" class="btn danger" data-auth-action="sign-out-all">Sign out everywhere</button></div>
      </div>
      ${notice}`;
  }
  if (a.phase === 'signed_out') {
    return `<h3 id="v3-account-settings-title">Account &amp; Login</h3>
      <div class="account-identity"><span class="account-identity-icon" aria-hidden="true">${AUTH_USER_ICON}</span><div class="account-identity-copy"><strong>Not signed in</strong><div class="muted small">No Google account is connected in this browser.</div></div></div>
      <p>Sign in with your verified Google account to open your own projects, conversations and results. Shall shows no previous account's workspace until the runtime verifies your identity.</p>
      <div class="row">${googleSignInButtonHtml()}<button type="button" class="btn" data-auth-action="help">Connection diagnostics</button></div>
      <div class="muted small" style="margin-top:6px;">Sign-in method: Google account (server-side sign-in). Your Google password is never requested by Shall.</div>
      ${notice}`;
  }
  if (a.phase === 'error') {
    return `<h3 id="v3-account-settings-title">Account &amp; Login</h3>
      <div class="account-identity"><span class="account-identity-icon" aria-hidden="true">${AUTH_USER_ICON}</span><div class="account-identity-copy"><strong>Account status unavailable</strong><div class="muted small">Not signed in</div></div></div>
      <p>${esc(a.error || 'The account service could not be reached.')}</p>
      <p class="muted small">For privacy, workspace data is not loaded while account status is unknown.</p>
      <div class="row"><button type="button" class="btn" data-auth-action="retry">Retry account check</button>${googleSignInButtonHtml()}<button type="button" class="btn" data-auth-action="help">Connection diagnostics</button></div>
      ${notice}`;
  }
  const legacyText = a.reason === 'unconfigured' || a.reason === 'unavailable'
    ? 'Google sign-in is not configured on this runtime yet.'
    : (a.reason === 'legacy' ? 'This runtime reports legacy local mode.' : 'This runtime did not expose a working account service.');
  return `<h3 id="v3-account-settings-title">Account &amp; Login</h3>
    <div class="account-identity"><span class="account-identity-icon" aria-hidden="true">${AUTH_USER_ICON}</span><div class="account-identity-copy"><strong>Local workspace — not signed in</strong><div class="muted small">${esc(legacyText)}</div></div></div>
    <p>You are using the local workspace on this device. It is not isolated or verified by a Google identity yet. Sign in with Google to use per-person authorization when the runtime provides it.</p>
    <div class="row">${googleSignInButtonHtml()}<button type="button" class="btn" data-auth-action="help">Connection diagnostics</button></div>
    ${notice}`;
}
function renderBlockedSettingsHtml() {
  const a = state.auth;
  return `<div class="view-inner auth-settings">
    <div class="view-title-row"><div><h2>Settings</h2><p>Account &amp; Login and connection diagnostics.</p></div><button type="button" class="btn ghost" data-auth-action="welcome">← Back</button></div>
    <div class="setting-grid">
      <div class="card setting-card account-settings-card" id="v3-account-settings" tabindex="-1">${accountSettingsHtml()}</div>
      <div class="card setting-card"><h3>Connection diagnostics</h3><p>Check whether this browser can reach the local runtime and its account service. Diagnostics are read-only.</p><div class="row"><button type="button" class="btn" data-auth-action="help">Open connection diagnostics</button><button type="button" class="btn" data-auth-action="retry">Retry account check</button></div><div class="muted small" style="margin-top:6px;">Status: ${esc(authPhaseLabel())}${a.probe ? ` · ${esc(a.probe.path)} → HTTP ${esc(a.probe.http || 0)}` : ''}</div></div>
    </div>
  </div>`;
}
function renderAuthLandingHtml() {
  const a = state.auth;
  const notice = accountNoticeHtml();
  if (a.phase === 'error') {
    return `<div class="view-inner auth-landing"><div class="auth-card">
      <div class="auth-mark" aria-hidden="true">${renderShallLogo({ variant: 'mark', height: 44, decorative: true })}</div>
      <div class="v6-kicker">PRIVATE WORKSPACE</div>
      <h2>We couldn't confirm your account</h2>
      <p>${esc(a.error || 'The account service is unavailable.')}</p>
      <p class="muted small">For your privacy, no projects, conversations, drafts or queue counts are loaded until the account service answers.</p>
      <div class="auth-actions">
        <button type="button" class="btn primary" data-auth-action="retry">Retry account check</button>
        ${googleSignInButtonHtml()}
        <button type="button" class="btn" data-auth-action="settings">Account &amp; Login settings</button>
        <button type="button" class="btn ghost" data-auth-action="help">Help &amp; connection diagnostics</button>
      </div>
      ${notice}
      <p class="muted small">Checked ${esc(fmtTime(a.lastCheckedAt) || 'just now')} · ${esc(a.probe?.path || AUTH_STATUS_PATH)} → HTTP ${esc(a.probe?.http || 0)}</p>
    </div></div>`;
  }
  if (a.phase === 'pending') {
    return `<div class="view-inner auth-landing"><div class="auth-card"><h2>Checking your account…</h2><p>No workspace content is loaded until the account service answers.</p></div></div>`;
  }
  return `<div class="view-inner auth-landing"><div class="auth-card">
    <div class="auth-mark" aria-hidden="true">${renderShallLogo({ variant: 'mark', height: 44, decorative: true })}</div>
    <div class="v6-kicker">PRIVATE WORKSPACE</div>
    <h2>Sign in to open your workspace</h2>
    <p>Shall keeps each person's work separate. Sign in with your verified Google account to open only your own projects, conversations and results.</p>
    ${a.reason === 'session-expired' ? '<div class="account-notice error" role="status">Your session could not be verified. Sign in again.</div>' : ''}
    <div class="auth-actions">
      ${googleSignInButtonHtml()}
      <button type="button" class="btn" data-auth-action="settings">Account &amp; Login settings</button>
      <button type="button" class="btn ghost" data-auth-action="help">Help &amp; connection diagnostics</button>
    </div>
    ${notice}
    <ul class="auth-points muted small">
      <li>You continue on Google's sign-in page; Shall never requests your Google password.</li>
      <li>This runtime verifies your identity with /api/v1/auth/me before anything is shown.</li>
      <li>No projects, conversations, drafts or queue counts are loaded until then.</li>
    </ul>
  </div></div>`;
}
function setHeaderText(title, subtitle) {
  const titleEl = $('#v3-view-title'); if (titleEl) titleEl.textContent = title;
  const subEl = $('#v3-view-subtitle'); if (subEl) subEl.textContent = subtitle;
}
function renderAuthScreen() {
  const a = state.auth;
  applyAuthChrome();
  if (!a.blocked) {
    // Legacy/local runtime with no active route (for example no workspace yet):
    // Settings and Account & Login are still reachable from the footer / Cmd+,.
    if (a.settingsOpen) {
      const meta = viewMetaFor('settings');
      setHeaderText(meta[0], meta[1]);
      const composer = $('#v3-composer-wrap'); if (composer) composer.hidden = true;
      renderSettings();
    }
    return;
  }
  const composer = $('#v3-composer-wrap'); if (composer) composer.hidden = true;
  for (const sel of ['#v3-primary-tabs', '#v3-header-tabs', '#v3-nav', '#v3-projects', '#v3-conversations', '#v3-panel-body', '#v3-sidebar-groups']) { const el = $(sel); if (el) el.innerHTML = ''; }
  const workspace = $('#v3-workspace-select'); if (workspace) { workspace.innerHTML = '<option value="">Sign in to see workspaces</option>'; workspace.disabled = true; }
  const project = $('#v3-project-select'); if (project) project.innerHTML = '<option value="">Sign in to see projects</option>';
  const agent = $('#v3-agent-select'); if (agent) agent.innerHTML = '';
  const panel = $('#v3-panel'); if (panel) panel.hidden = true;
  const viewEl = $('#v3-view'); if (!viewEl) return;
  if (a.screen === 'settings') {
    const meta = viewMetaFor('settings');
    setHeaderText(meta[0], 'Account & Login and connection diagnostics');
    viewEl.className = 'view';
    viewEl.innerHTML = renderBlockedSettingsHtml();
  } else {
    setHeaderText('Welcome', 'Sign in to open your private workspace');
    viewEl.className = 'view';
    viewEl.innerHTML = renderAuthLandingHtml();
  }
  closeSidebar();
}
function focusAccountSettingsSection() {
  const target = $('#v3-account-settings'); if (!target) return;
  try { target.scrollIntoView?.({ block: 'start' }); } catch { /* scroll is optional */ }
  try { target.focus?.({ preventScroll: true }); } catch { /* focus is best-effort */ }
}
async function openAccountSettings() {
  if (state.auth.locked) return;
  closeAccountMenu({ restoreFocus: false });
  const a = state.auth;
  if (a.blocked || !nav) {
    a.settingsOpen = true;
    if (a.blocked) a.screen = 'settings';
    renderAuthScreen();
  } else {
    if (state.view === 'settings') renderSettings();
    else {
      const result = await navigateAction({ type: 'navigate', view: 'settings', source: 'account-menu' });
      if (result && !result.changed) renderSettings();
    }
    const meta = viewMetaFor('settings'); setHeaderText(meta[0], meta[1]);
    a.settingsOpen = true;
  }
  focusAccountSettingsSection();
}
function syncAccountUi() {
  const a = state.auth;
  renderAccountFooter();
  if (a.menuOpen) renderAccountMenu();
  if (a.locked) { renderLockScreen(); return; }
  if (a.blocked) { renderAuthScreen(); return; }
  if (state.view === 'settings' || a.settingsOpen) {
    if (nav) renderSettings(); else renderAuthScreen();
  }
}

// --- actions: Google start, sign-out, lock/reauth, sessions, diagnostics
function authStartErrorMessage(error) {
  const status = Number(error?.status || 0);
  if ([404, 405, 501].includes(status)) return 'Google sign-in is not configured on this runtime yet (route not found).';
  if (status === 401 || status === 403) return 'Google sign-in was refused by this runtime.';
  return `Google sign-in could not start: ${error?.message || 'unknown error'}`;
}
async function startGoogleSignIn({ intent = 'signin', prompt = null } = {}) {
  const a = state.auth;
  if (a.busy) return;
  a.busy = 'signin'; a.notice = null;
  renderAccountFooter();
  const body = { returnTo: '/v3', channel: 'web' };
  if (intent !== 'signin') body.intent = intent;
  if (intent === 'reauth') body.reauth = true;
  if (intent === 'switch_account') body.switchAccount = true;
  if (intent === 'add_account') body.addAccount = true;
  if (prompt) body.prompt = prompt;
  try {
    const data = await post(AUTH_START_PATH, body);
    const url = authStartUrl(data);
    if (!url) throw Object.assign(new Error('The runtime did not return a Google sign-in URL.'), { status: 502 });
    if (!isSafeAuthRedirect(url)) throw Object.assign(new Error('The runtime returned an unexpected sign-in redirect.'), { status: 502 });
    a.busy = null;
    a.notice = { kind: 'ok', text: 'Redirecting to Google…' };
    if (typeof location.assign === 'function') location.assign(url); else location.href = url;
  } catch (error) {
    a.busy = null;
    a.notice = { kind: 'error', text: authStartErrorMessage(error) };
    toast(a.notice.text);
  }
  syncAccountUi();
}
let idleLockTimer = null;
let idleLockBound = false;
function clearIdleLock() { clearTimeout(idleLockTimer); idleLockTimer = null; }
function setupIdleLock() {
  clearIdleLock();
  if (!authIsSignedIn() || state.auth.locked || state.auth.blocked) return;
  const minutes = autoLockMinutes(); if (!minutes) return;
  if (!idleLockBound) {
    idleLockBound = true;
    const touch = () => { if (state.auth.locked || state.auth.blocked) return; setupIdleLock(); };
    document.addEventListener('pointerdown', touch, { passive: true });
    document.addEventListener('keydown', touch);
  }
  idleLockTimer = setTimeout(() => { lockShall('inactivity'); }, minutes * 60000);
}
function setAutoLockMinutes(value) {
  const next = AUTH_AUTO_LOCK_OPTIONS.some(([minutes]) => minutes === String(value)) ? String(value) : '0';
  try { if (next === '0') localStorage.removeItem(AUTH_AUTO_LOCK_KEY); else localStorage.setItem(AUTH_AUTO_LOCK_KEY, next); } catch { /* mirror only */ }
  setupIdleLock();
  toast(next === '0' ? 'Auto-lock is off for this browser.' : `This browser will lock after ${next} minutes of inactivity.`);
}
function lockScreenTabTrap(event) {
  if (event.key !== 'Tab') return;
  const box = event.currentTarget; if (!box) return;
  const focusables = [...box.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
  if (!focusables.length) { event.preventDefault(); return; }
  const first = focusables[0]; const last = focusables[focusables.length - 1]; const active = document.activeElement;
  if (event.shiftKey && (active === first || active === box)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
}
function removeLockScreen() {
  const el = $('#v3-lock-screen'); if (el) { try { el.remove(); } catch { /* ignore */ } }
  const app = $('#v3-app'); if (app) { app.inert = false; app.removeAttribute('aria-hidden'); }
}
function renderLockScreen() {
  const a = state.auth; if (!a.locked) return;
  let el = $('#v3-lock-screen');
  if (!el) {
    el = document.createElement('div');
    el.id = 'v3-lock-screen'; el.className = 'lock-screen';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'v3-lock-title');
    el.addEventListener('click', (event) => { const btn = event.target?.closest?.('[data-auth-action]'); if (btn) dispatchAuthAction(btn.dataset.authAction); });
    el.addEventListener('keydown', lockScreenTabTrap);
    document.body.appendChild(el);
  }
  const name = a.user?.name || a.user?.email || '';
  const serverConfirmed = a.lockMode === 'server';
  const notice = a.notice ? accountNoticeHtml() : (a.lockFailure ? `<div class="account-notice error" role="status">Server lock could not be confirmed (${esc(a.lockFailure)}). A local screen lock is applied on this browser.</div>` : '');
  el.innerHTML = `<div class="lock-card">
    <div class="auth-user-badge" aria-hidden="true">${AUTH_USER_ICON}</div>
    <div class="v6-kicker">LOCKED</div>
    <h2 id="v3-lock-title">Shall is locked</h2>
    <p>${name ? `${esc(name)}, your ` : 'Your '}workspace is hidden.</p>
    <p class="muted small">${serverConfirmed ? 'The runtime confirmed this session is locked. Re-authenticate with Google to continue.' : 'Local screen lock only — this runtime has not confirmed a server-side session lock. Re-authenticate with Google to continue on this browser.'}</p>
    <div id="v3-lock-notice" role="status" aria-live="polite">${notice}</div>
    <button type="button" class="google-signin-button" data-auth-action="unlock"${a.busy === 'signin' ? ' disabled' : ''}>${AUTH_GOOGLE_G}<span>Unlock with Google</span></button>
    <button type="button" class="btn ghost" data-auth-action="sign-out-locked">Sign out of this browser</button>
  </div>`;
  const app = $('#v3-app'); if (app) { app.inert = true; app.setAttribute('aria-hidden', 'true'); }
  const focusTarget = el.querySelector('[data-auth-action="unlock"]'); if (focusTarget) { try { focusTarget.focus({ preventScroll: true }); } catch { /* focus is best-effort */ } }
}
async function lockShall(reason = 'manual') {
  const a = state.auth;
  if (a.locked || !authIsSignedIn()) return;
  clearIdleLock();
  if ($('#v3-modal') && !$('#v3-modal').hidden) closeModal();
  closeAccountMenu({ restoreFocus: false });
  a.busy = 'lock'; a.notice = null; a.lockFailure = null;
  let serverLocked = false;
  try { await post(AUTH_LOCK_PATH, reason === 'inactivity' ? { reason: 'inactivity' } : {}); serverLocked = true; }
  catch (error) { if (![404, 405, 501].includes(Number(error?.status || 0))) a.lockFailure = error?.message || 'lock request failed'; }
  a.busy = null;
  a.locked = true; a.lockedAt = new Date().toISOString(); a.lockMode = serverLocked ? 'server' : 'local';
  resetWorkspaceMemory();
  renderAccountFooter();
  renderLockScreen();
}
function finishSignedOut() {
  const a = state.auth;
  closeAccountMenu({ restoreFocus: false });
  removeLockScreen();
  resetWorkspaceMemory();
  clearAccountMirrors();
  clearIdleLock();
  a.phase = 'signed_out'; a.blocked = true; a.locked = false; a.lockMode = null; a.lockedAt = null; a.lockFailure = null;
  a.user = null; a.session = null; a.policy = null; a.error = null; a.screen = 'welcome'; a.settingsOpen = false; a.configured = true; a.reason = 'signed-out'; a.notice = null; a.busy = null;
  try { history.replaceState(null, '', '/v3'); } catch { /* URL mirror only */ }
  renderAccountFooter();
  renderAuthScreen();
}
async function performSignOut(scope = 'here') {
  const a = state.auth;
  if (a.busy === 'signout') return false;
  a.busy = 'signout'; a.notice = null;
  const button = scope === 'all' ? $('#v3-signout-all') : $('#v3-signout-here');
  if (button) button.disabled = true;
  try {
    const data = await post(AUTH_LOGOUT_PATH, scope === 'all' ? { scope: 'all', everywhere: true } : { scope: 'here', everywhere: false });
    a.busy = null;
    // The base runtime's logout ends only this session and does not echo the
    // requested scope. Never claim "everywhere" unless the runtime confirms it.
    const everywhereConfirmed = scope !== 'all' || Boolean(data && (data.everywhere === true || data.scope === 'all' || data.allSessions === true || data.revokedAll === true || data.everywhereConfirmed === true || Number(data.revokedCount) > 1));
    if ($('#v3-modal') && !$('#v3-modal').hidden) closeModal();
    finishSignedOut();
    if (scope === 'all' && !everywhereConfirmed) {
      a.notice = { kind: 'error', text: 'Signed out in this browser. This runtime only confirmed that this session ended — other devices may still be signed in.' };
      renderAuthScreen();
      toast('Signed out in this browser. Other devices were not confirmed as signed out.');
    } else toast(scope === 'all' ? 'Signed out everywhere.' : 'Signed out in this browser.');
    return true;
  } catch (error) {
    a.busy = null;
    const status = Number(error?.status || 0);
    const text = [404, 405, 501].includes(status) ? 'Sign-out is not available on this runtime yet (route not found).' : `Sign-out failed: ${error?.message || 'unknown error'}`;
    a.notice = { kind: 'error', text };
    toast(text);
    if (button) button.disabled = false;
    const modalNotice = $('#v3-signout-notice'); if (modalNotice) modalNotice.innerHTML = accountNoticeHtml();
    syncAccountUi();
    return false;
  }
}
function openSignOutModal() {
  const email = state.auth.user?.email;
  openModal(`<h2 id="v3-modal-title">Sign out</h2>
    <p>Choose how to sign out${email ? ` of <strong dir="auto">${esc(email)}</strong>` : ''}.</p>
    <div id="v3-signout-notice" role="status" aria-live="polite">${accountNoticeHtml()}</div>
    <div class="card" style="box-shadow:none;margin-bottom:8px;"><strong>Sign out here</strong><div class="muted small">Ends the session in this browser and clears local drafts for this browser. Other browsers and devices stay signed in. Work saved to your account is not deleted.</div><button type="button" class="btn" id="v3-signout-here" style="margin-top:8px;">Sign out here</button></div>
    <div class="card" style="box-shadow:none;"><strong>Sign out everywhere</strong><div class="muted small">Ends every active session for this account on all browsers and devices when this runtime supports it. If the runtime only ends this session, Shall tells you that other devices were not confirmed. You will need to sign in again on each device. Work saved to your account is not deleted.</div><button type="button" class="btn danger" id="v3-signout-all" style="margin-top:8px;">Sign out everywhere</button></div>
    <div class="form-actions"><button type="button" class="btn" id="v3-signout-cancel">Cancel</button></div>`);
  $('#v3-signout-cancel').onclick = closeModal;
  $('#v3-signout-here').onclick = () => { performSignOut('here'); };
  $('#v3-signout-all').onclick = () => { performSignOut('all'); };
}
function openSwitchAccountModal() {
  const email = state.auth.user?.email;
  openModal(`<h2 id="v3-modal-title">Switch account</h2>
    <p>You will be signed out in this browser${email ? ` (currently <span dir="auto">${esc(email)}</span>)` : ''}, then continue with Google to choose another account. Other sessions stay signed in, and work saved to your account is not deleted.</p>
    <div class="form-actions"><button type="button" class="btn" id="v3-switch-cancel">Cancel</button><button type="button" class="btn primary" id="v3-switch-continue">Continue to Google</button></div>`);
  $('#v3-switch-cancel').onclick = closeModal;
  $('#v3-switch-continue').onclick = async () => {
    const button = $('#v3-switch-continue'); if (button) button.disabled = true;
    closeModal();
    const signedOut = await performSignOut('here');
    if (signedOut) await startGoogleSignIn({ intent: 'switch_account', prompt: 'select_account' });
  };
}
function authSessionRowHtml(session, currentId) {
  const id = session?.id ?? session?.sessionId ?? session?.session_id ?? null;
  const current = session?.current === true || session?.isCurrent === true || (id && currentId && String(id) === String(currentId));
  return `<div class="device-row"><div style="flex:1;min-width:0;"><strong>${esc(session?.label || session?.name || session?.channel || session?.device || 'Session')}</strong>${current ? ' <span class="badge green">This browser</span>' : ''}<div class="muted small">${session?.channel ? esc(session.channel) + ' · ' : ''}${session?.createdAt ? 'started ' + esc(fmtTime(session.createdAt)) : 'start time not reported'}${session?.lastSeenAt ? ' · last seen ' + esc(fmtTime(session.lastSeenAt)) : ''}${session?.expiresAt ? ' · expires ' + esc(fmtTime(session.expiresAt)) : ''}</div></div>${id && !current ? `<button type="button" class="btn small" data-session-revoke="${esc(String(id))}">Revoke</button>` : ''}</div>`;
}
async function openAccountSessionsModal() {
  const a = state.auth;
  const email = a.user?.email;
  openModal(`<h2 id="v3-modal-title">Sessions &amp; devices</h2>
    <p class="muted small">${email ? `Sessions for <span dir="auto">${esc(email)}</span>. ` : ''}Session listing is read from this runtime only; nothing is invented.</p>
    <div id="v3-sessions-body" role="region" aria-live="polite"><div class="muted small">Reading sessions…</div></div>
    <div class="form-actions" style="flex-wrap:wrap;">
      <button type="button" class="btn" id="v3-sessions-remote">Open Remote Control &amp; devices</button>
      <button type="button" class="btn" id="v3-sessions-signout">Sign out…</button>
      <button type="button" class="btn primary" id="v3-sessions-close">Close</button>
    </div>`);
  $('#v3-sessions-close').onclick = closeModal;
  $('#v3-sessions-signout').onclick = () => { closeModal(); openSignOutModal(); };
  $('#v3-sessions-remote').onclick = () => { closeModal(); if (state.auth.blocked || !nav) { toast('Sign in to manage paired remote devices.'); return; } setView('remote'); };
  const body = $('#v3-sessions-body');
  const current = authSessionRowHtml(a.session && typeof a.session === 'object' && (a.session.id || a.session.createdAt) ? { ...a.session, current: true, label: 'This browser' } : { current: true, label: 'This browser', channel: a.session?.channel || null, createdAt: a.session?.createdAt, expiresAt: a.session?.expiresAt }, a.session?.id);
  const res = await authJsonRequest(AUTH_SESSIONS_PATH);
  if (!body) return;
  if (res.networkError || res.status === 404 || res.status === 405 || res.status === 501) {
    body.innerHTML = `<div class="section-heading muted small">Current session</div>${current}<div class="account-notice" role="status">This runtime does not expose a session list yet. <strong>Sign out here</strong> ends this browser's session; <strong>Sign out everywhere</strong> ends all sessions only when the runtime supports it. You can also manage paired remote devices in Remote Control.</div>`;
    return;
  }
  if (!res.ok) {
    body.innerHTML = `<div class="section-heading muted small">Current session</div>${current}<div class="account-notice error" role="status">Sessions could not be listed (HTTP ${esc(res.status || 0)}).</div>`;
    return;
  }
  const list = Array.isArray(res.data?.sessions) ? res.data.sessions : (Array.isArray(res.data?.devices) ? res.data.devices : (Array.isArray(res.data) ? res.data : []));
  body.innerHTML = `<div class="section-heading muted small">Current session</div>${current}<div class="section-heading muted small" style="margin-top:8px;">Account sessions</div>${list.length ? list.map((session) => authSessionRowHtml(session, a.session?.id)).join('') : '<div class="muted small">The runtime returned no active sessions list.</div>'}`;
  for (const button of [...body.querySelectorAll('[data-session-revoke]')]) {
    button.onclick = async () => {
      const id = button.dataset.sessionRevoke;
      button.disabled = true;
      try {
        await post(`${AUTH_SESSIONS_PATH}/${encodeURIComponent(id)}/revoke`, {});
        toast('Session revoked.');
        await openAccountSessionsModal();
      } catch (error) {
        button.disabled = false;
        toast([404, 405, 501].includes(Number(error?.status || 0)) ? 'Revoking individual sessions is not supported by this runtime yet.' : error.message || 'The session could not be revoked.');
      }
    };
  }
}
function openHelpDiagnostics() {
  const a = state.auth;
  const probe = a.probe || {};
  openModal(`<h2 id="v3-modal-title">Help &amp; connection diagnostics</h2>
    <p>Check this browser's connection to the local Shall runtime. Diagnostics are read-only.</p>
    <div class="account-help-summary">
      <div><span class="muted">Account:</span> <strong>${esc(authPhaseLabel())}</strong></div>
      <div><span class="muted">Auth status check:</span> ${probe.path ? `${esc(probe.path)} → HTTP ${esc(probe.http || 0)}` : 'not checked yet'}</div>
      <div><span class="muted">Last checked:</span> ${esc(fmtTime(a.lastCheckedAt) || '—')}</div>
    </div>
    <div id="v3-help-health" role="region" aria-live="polite"></div>
    <div class="form-actions" style="flex-wrap:wrap;">
      <button type="button" class="btn" id="v3-help-check">Check connection</button>
      <button type="button" class="btn" id="v3-help-runtime">Open runtime diagnostics</button>
      <button type="button" class="btn" id="v3-help-retry">Retry account check</button>
      <button type="button" class="btn primary" id="v3-help-close">Close</button>
    </div>`);
  $('#v3-help-close').onclick = closeModal;
  $('#v3-help-check').onclick = () => { checkRuntimeConnection(); };
  $('#v3-help-runtime').onclick = () => { closeModal(); openRuntimeDiagnostics(); };
  $('#v3-help-retry').onclick = async () => { closeModal(); await retryAccountResolution(); };
}
async function checkRuntimeConnection() {
  const out = $('#v3-help-health'); if (!out) return;
  out.innerHTML = '<div class="account-notice" role="status">Checking /api/v1/health…</div>';
  try {
    const res = await fetch('/api/v1/health', { headers: { accept: 'application/json' }, credentials: 'same-origin' });
    let text = ''; try { text = await res.text(); } catch { text = ''; }
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) { out.innerHTML = `<div class="account-notice error" role="status">Runtime health answered HTTP ${esc(res.status || 0)}.</div>`; return; }
    const label = data?.status && typeof data.status === 'string' ? data.status : (data?.ok === false ? 'unhealthy' : 'reachable');
    out.innerHTML = `<div class="account-notice ok" role="status">Runtime ${esc(label)} · ${esc(fmtTime(data?.time) || new Date().toLocaleTimeString())}</div>`;
  } catch (error) {
    out.innerHTML = `<div class="account-notice error" role="status">Runtime health could not be reached: ${esc(error?.message || 'network error')}</div>`;
  }
}
async function retryAccountResolution() {
  const a = state.auth;
  if (a.busy === 'retry') return;
  a.busy = 'retry'; a.notice = null;
  renderAccountFooter();
  await resolveAccount();
  a.busy = null;
  if (a.locked) { renderLockScreen(); return; }
  if (a.blocked) { renderAuthScreen(); return; }
  if (!nav) {
    try {
      await initComposerSelectors();
      await loadRoles();
      const booted = await bootNavigation();
      if (booted) { await refreshPermissionState(); await refreshBadges(); renderAttachChips(); restoreDraft(); setupIdleLock(); }
      else renderAttachChips();
    } catch (error) {
      a.notice = { kind: 'error', text: error?.message || 'The workspace could not be loaded.' };
      syncAccountUi();
    }
  } else syncAccountUi();
}
function dispatchAuthAction(action) {
  if (!action) return;
  Promise.resolve(handleAuthAction(action)).catch((error) => {
    state.auth.notice = { kind: 'error', text: error?.message || 'The account action failed.' };
    toast(state.auth.notice.text);
    syncAccountUi();
  });
}
async function handleAuthAction(action) {
  if (!action) return;
  if (action === 'signin') { await startGoogleSignIn({ intent: 'signin' }); return; }
  if (action === 'retry') { await retryAccountResolution(); return; }
  if (action === 'settings' || action === 'account-settings') { await openAccountSettings(); return; }
  if (action === 'emergency') { openEmergencyPanel(); return; }
  if (action === 'help') { openHelpDiagnostics(); return; }
  if (action === 'welcome') { state.auth.screen = 'welcome'; state.auth.settingsOpen = false; renderAuthScreen(); return; }
  if (action === 'reauth') { await startGoogleSignIn({ intent: 'reauth', prompt: 'select_account' }); return; }
  if (action === 'switch-account') { openSwitchAccountModal(); return; }
  if (action === 'add-account') { await startGoogleSignIn({ intent: 'add_account', prompt: 'select_account' }); return; }
  if (action === 'sessions') { await openAccountSessionsModal(); return; }
  if (action === 'lock') { await lockShall('manual'); return; }
  if (action === 'sign-out' || action === 'sign-out-here' || action === 'sign-out-all') { openSignOutModal(); return; }
  if (action === 'sign-out-locked') { await performSignOut('here'); return; }
  if (action === 'unlock') { await startGoogleSignIn({ intent: 'reauth', prompt: 'select_account' }); return; }
}

// ---------------------------------------------------------------------------
// Modals / palette / conversation menu
// ---------------------------------------------------------------------------
function openModal(html, { wide = false } = {}) {
  modalReturnFocus = document.activeElement; state.modalCleanup = null;
  const overlay = $('#v3-modal'); const box = $('#v3-modal-box'); const app = $('#v3-app');
  box.style.width = wide ? 'min(920px, 96vw)' : '';
  box.innerHTML = html; overlay.hidden = false;
  if (app) { app.inert = true; app.setAttribute('aria-hidden', 'true'); }
  box.focus({ preventScroll: true });
}
function openWideModal(html) { openModal(html, { wide: true }); }
function closeModal() {
  const cleanup = state.modalCleanup; state.modalCleanup = null;
  $('#v3-modal').hidden = true; $('#v3-modal-box').innerHTML = '';
  if (cleanup) { try { cleanup(); } catch { /* modal cleanup must not block closing */ } }
  const app = $('#v3-app'); if (app) { app.inert = false; app.removeAttribute('aria-hidden'); }
  if (modalReturnFocus?.focus) { try { modalReturnFocus.focus({ preventScroll: true }); } catch { /* element gone */ } }
  modalReturnFocus = null;
}
async function forgetConversationRoute(id) {
  rememberConversation(null);
  state.messages = [];
  await loadConversations(state.projectId);
  const result = await navigateAction({ type: 'navigate', conversationId: null, folderId: null, source: 'conversation-list' });
  if (result && !result.changed && state.view === 'chat') renderChat();
}
function openConversationMenu(id) {
  const c = state.conversations.find((x) => x.id === id); if (!c) return;
  openModal(`<h2 id="v3-modal-title">${esc(c.title)}</h2><p>${c.messageCount} message${c.messageCount === 1 ? '' : 's'} · updated ${esc(fmtTime(c.updatedAt))}</p>
    <div class="form-actions" style="justify-content:flex-start;flex-wrap:wrap;">
      <button class="btn" id="conv-rename">Rename</button><button class="btn" id="conv-pin">${c.pinned ? 'Unpin' : 'Pin'}</button>
      <button class="btn" id="conv-archive">Archive</button><button class="btn danger" id="conv-delete">Delete</button><button class="btn ghost" id="conv-close">Close</button></div>`);
  $('#conv-close').onclick = closeModal;
  $('#conv-rename').onclick = async () => { const title = prompt('Rename conversation', c.title); if (!title || !title.trim()) return; try { await patch(`/api/v1/conversations/${id}`, { projectId: state.projectId, title: title.trim() }); closeModal(); await loadConversations(); toast('Conversation renamed.'); } catch (e) { toast(e.message); } };
  $('#conv-pin').onclick = async () => { try { await post(`/api/v1/conversations/${id}/${c.pinned ? 'unpin' : 'pin'}`, { projectId: state.projectId }); closeModal(); await loadConversations(); } catch (e) { toast(e.message); } };
  $('#conv-archive').onclick = async () => { try { await post(`/api/v1/conversations/${id}/archive`, { projectId: state.projectId }); closeModal(); if (state.conversationId === id) await forgetConversationRoute(id); else await loadConversations(state.projectId); toast('Conversation archived.'); } catch (e) { toast(e.message); } };
  $('#conv-delete').onclick = async () => { if (!confirm('Delete this conversation? It is soft-deleted and can be restored by the owner.')) return; try { await post(`/api/v1/conversations/${id}/delete`, { projectId: state.projectId }); closeModal(); if (state.conversationId === id) await forgetConversationRoute(id); else await loadConversations(state.projectId); toast('Conversation deleted (recoverable).'); } catch (e) { toast(e.message); } };
}
function buildPaletteItems() {
  const items = [];
  for (const n of NAV) items.push({ label: `Go to ${n.label}`, kind: 'view', run: () => setView(n.id) });
  for (const id of EXPERIENCE_IDS) items.push({ label: `Switch experience — ${PRIMARY_TABS.find((t) => t.id === id)?.label || id}`, kind: 'experience', run: () => activatePrimaryTab(id) });
  for (const w of state.workspaces) items.push({ label: `Switch workspace — ${w.name || w.id}`, kind: 'workspace', run: () => chooseWorkspaceExplicitly(w.id) });
  items.push({ label: 'New chat', kind: 'action', run: () => newChat() });
  items.push({ label: 'New backlog', kind: 'action', run: () => openNewBacklogModal() });
  items.push({ label: 'Diagnose Shall', kind: 'action', run: () => diagnoseShall() });
  items.push({ label: 'Runtime diagnostics', kind: 'action', run: () => openRuntimeDiagnostics() });
  items.push({ label: 'Emergency controls — stop, pause or revoke', kind: 'action', run: () => openEmergencyPanel() });
  for (const [mode, meta] of Object.entries(MODE_META)) items.push({ label: `Switch to ${meta.label} mode`, kind: 'experience', run: () => changeMode(mode) });
  items.push({ label: 'Show blocked work', kind: 'filter', run: async () => { state.progressFilters = new Set(['blocked']); await setView('progress'); } });
  items.push({ label: 'Show items waiting for my decision', kind: 'filter', run: () => setView('actions') });
  items.push({ label: 'Connect a phone (Remote Control)', kind: 'action', run: () => setView('remote') });
  items.push({ label: 'Toggle theme', kind: 'action', run: () => { applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); if (state.view === 'settings') renderSettings(); } });
  for (const p of state.projects) items.push({ label: `Switch project — ${p.name}`, kind: 'project', run: () => selectProject(p.id) });
  for (const c of state.conversations) items.push({ label: `Open conversation — ${c.title}`, kind: 'conversation', run: () => openConversation(c.id) });
  return items;
}
function renderPalette() {
  const q = $('#v3-palette-input').value.trim().toLowerCase();
  const items = state.paletteItems.filter((i) => !q || i.label.toLowerCase().includes(q)).slice(0, 18);
  state.paletteVisible = items;
  if (state.paletteIndex >= items.length) state.paletteIndex = 0;
  if (state.paletteIndex < 0) state.paletteIndex = 0;
  $('#v3-palette-list').innerHTML = items.length ? `<div class="palette-group-label">Actions</div>` + items.map((i, idx) => `<button class="palette-item${idx === state.paletteIndex ? ' active' : ''}" id="palette-opt-${idx}" data-palette-index="${idx}"><span>${esc(i.label)}</span><span class="kind">${esc(i.kind)}</span></button>`).join('') : '<div class="empty" style="padding:24px;"><p>No matching command.</p></div>';
  const input = $('#v3-palette-input');
  if (items.length) input.setAttribute('aria-activedescendant', `palette-opt-${state.paletteIndex}`); else input.removeAttribute('aria-activedescendant');
  const status = $('#v3-palette-status');
  if (status) status.textContent = items.length ? `${items.length} command${items.length === 1 ? '' : 's'} available` : 'No matching command';
}
function openPalette() {
  if (!authContentAllowed()) return;
  paletteReturnFocus = document.activeElement;
  state.paletteItems = buildPaletteItems(); state.paletteVisible = state.paletteItems; state.paletteIndex = 0;
  $('#v3-palette').hidden = false; const input = $('#v3-palette-input'); input.value = ''; renderPalette(); input.focus();
  const app = $('#v3-app'); if (app) { app.inert = true; app.setAttribute('aria-hidden', 'true'); }
}
function closePalette() {
  $('#v3-palette').hidden = true;
  const app = $('#v3-app'); if (app) { app.inert = false; app.removeAttribute('aria-hidden'); }
  if (paletteReturnFocus?.focus) { try { paletteReturnFocus.focus({ preventScroll: true }); } catch { /* element gone */ } }
  paletteReturnFocus = null;
}
async function runPaletteIndex(index) {
  const item = state.paletteVisible?.[index]; if (!item) return;
  closePalette(); await item.run();
}

// ---------------------------------------------------------------------------
// Delegated events
// ---------------------------------------------------------------------------
function handleViewClick(e) {
  const t = e.target.closest('button, [data-suggestion]'); if (!t) return;
  if (t.dataset.authAction) { dispatchAuthAction(t.dataset.authAction); return; }
  if (state.auth.blocked) return;
  if (handleGoalActionClick(t)) return;
  if (t.dataset && t.dataset.goalNew !== undefined) { state.goalCreateContext = { mode: 'next' }; openGoalCreateModal(); return; }
  if (t.dataset.view) { e.preventDefault(); setView(t.dataset.view); return; }
  if (t.dataset.suggestion) { const ta = $('#v3-input'); ta.value = t.dataset.suggestion; autosize(); saveDraft(); ta.focus(); return; }
  if (t.dataset.openConversation !== undefined) { if (t.dataset.openConversation) openConversation(t.dataset.openConversation); return; }
  if (t.dataset.openProgress) { state.progressExpanded.add(t.dataset.openProgress); saveExpanded(); setView('progress').then(() => loadProgressDetail(t.dataset.openProgress, { silent: true })); return; }
  if (t.dataset.cancelPrompt) { cancelPrompt(t.dataset.cancelPrompt); return; }
  if (t.dataset.messageActions) { openConversationMenuForPrompt(t.dataset.messageActions); return; }
  if (state.view === 'game' || (typeof state.view === 'string' && state.view.startsWith('game-'))) {
    if (t.hasAttribute('data-game-new')) { openGameNewModal(); return; }
    if (t.hasAttribute('data-game-engines-discover')) { post('/api/v1/game-studio/engines/discover', {}).then((r) => { const detected = (r.engines || []).filter((e) => e.status !== 'not_detected').length; toast(`Engine discovery complete: ${detected} detected.`); return loadGameStudio(); }).catch((error) => toast(error.message)); return; }
    if (t.dataset.gameOpen) { openGameGddModal(t.dataset.gameOpen); return; }
    if (t.dataset.gameBudget) { openGameBudgetModal(t.dataset.gameBudget); return; }
    if (t.dataset.gameStudios) { openGameCreativeStudios(t.dataset.gameStudios); return; }
    if (t.dataset.gameMonetization) { openGameMonetizationModal(t.dataset.gameMonetization); return; }
    if (t.dataset.gameBuilds) { openGameBuildsModal(t.dataset.gameBuilds); return; }
    if (t.dataset.gamePlay) { openGamePlayUrl(t.dataset.gamePlay); return; }
    if (t.dataset.gameWorkforce) { openGameWorkforceModal(t.dataset.gameWorkforce); return; }
    if (t.dataset.gameGodot) { post(`/api/v1/game-studio/games/${encodeURIComponent(t.dataset.gameGodot)}/godot-project`, {}).then((r) => { toast('Godot 4 project scaffold created: ' + r.engineProjectRef); return loadGameStudio(); }).catch((error) => toast(error.message)); return; }
    if (t.dataset.gameGodotReference) { if (!confirm('Create the full three-level Godot reference project? This replaces the active Godot project path and clears the existing export until re-exported. Initial parity gaps: Arabic UI, sound, cinematic/creative query, touch and FPS HUD.')) return; post(`/api/v1/game-studio/games/${encodeURIComponent(t.dataset.gameGodotReference)}/godot-reference`, {}).then((r) => { toast('Godot 4 three-level reference project created: ' + r.engineProjectRef); return loadGameStudio(); }).catch((error) => toast(error.message)); return; }
    if (t.dataset.gameGodotExport) { post(`/api/v1/game-studio/games/${encodeURIComponent(t.dataset.gameGodotExport)}/godot-export`, {}).then((r) => { toast('Godot web export complete: ' + r.engineExportRef); return loadGameStudio(); }).catch((error) => toast(error.message)); return; }
    if (t.dataset.gameGodotMacos) { post(`/api/v1/game-studio/games/${encodeURIComponent(t.dataset.gameGodotMacos)}/godot-macos-export`, {}).then((r) => { toast(`Godot macOS export complete: ${r.engineExportRef} · codesign ${r.codesignVerified ? 'verified' : 'unverified'}`); return loadGameStudio(); }).catch((error) => toast(error.message)); return; }
    if (t.dataset.gameGdd) { post(`/api/v1/game-studio/games/${encodeURIComponent(t.dataset.gameGdd)}/gdd`, {}).then(() => loadGameStudio()).catch((error) => toast(error.message)); return; }
    if (t.dataset.gameEngineConfigure) { post(`/api/v1/game-studio/engines/${encodeURIComponent(t.dataset.gameEngineConfigure)}/configure`, { configured: t.dataset.gameConfigValue === 'true' }).then(() => loadGameStudio()).catch((error) => toast(error.message)); return; }
    return;
  }
  if (state.view === 'home') {
    if (t.dataset.briefingPeriod) { state.homePeriod = t.dataset.briefingPeriod; loadHome().catch((error) => toast(error.message)); return; }
    return;
  }
  if (state.view === 'chat') return;
  if (state.view === 'backlog') {
    if (t.dataset.backlogFilter) { state.backlogId = t.dataset.backlogFilter; renderBacklog(); return; }
    if (t.dataset.backlogCategory) { state.backlogCategory = state.backlogCategory === t.dataset.backlogCategory ? 'all' : t.dataset.backlogCategory; renderBacklog(); return; }
    if (t.dataset.backlogMode) { state.backlogMode = t.dataset.backlogMode; renderBacklog(); return; }
    if (t.hasAttribute('data-open-new-backlog')) { openNewBacklogModal(); return; }
    if (t.dataset.releasePrompt) { promptAction('release', t.dataset.releasePrompt, 'Release this prompt to the scheduler?'); return; }
    if (t.hasAttribute('data-bulk-clear')) { state.backlogSelected.clear(); renderBacklog(); return; }
    if (t.hasAttribute('data-bulk-cancel')) { bulkCancel(); return; }
    if (t.hasAttribute('data-bulk-priority')) { bulkChange('priority'); return; }
    if (t.hasAttribute('data-bulk-move')) { bulkChange('move'); return; }
    return;
  }
  if (state.view === 'progress') {
    if (t.dataset.progressFilter) {
      if (t.dataset.progressFilter === 'all') state.progressFilters.clear();
      else if (state.progressFilters.has(t.dataset.progressFilter)) state.progressFilters.delete(t.dataset.progressFilter);
      else state.progressFilters.add(t.dataset.progressFilter);
      loadProgress().catch((e) => toast(e.message)); return;
    }
    if (t.dataset.expand) {
      const mode = t.dataset.expand;
      if (mode === 'none') state.progressExpanded.clear();
      else if (mode === 'all') state.progress.forEach((p) => state.progressExpanded.add(p.id));
      else {
        const cats = mode === 'active' ? ['in_progress'] : mode === 'blocked' ? ['blocked'] : ['action_required'];
        state.progress.filter((p) => p.categories.some((c) => cats.includes(c))).forEach((p) => state.progressExpanded.add(p.id));
      }
      saveExpanded(); renderProgress(); return;
    }
    if (t.dataset.verifyCriterion) { verifyCriterion(t.dataset.verifyCriterion, t.dataset.promptId); return; }
    if (t.dataset.reopenCriterion) { reopenCriterion(t.dataset.reopenCriterion, t.dataset.promptId); return; }
    if (t.dataset.removeCriterion) { removeCriterion(t.dataset.removeCriterion, t.dataset.promptId); return; }
    if (t.hasAttribute('data-add-scope')) { addScope(t.dataset.promptId); return; }
    if (t.dataset.retryPrompt) { promptAction('retry', t.dataset.retryPrompt, 'Retry this prompt from the queue?'); return; }
    return;
  }
  if (state.view === 'actions') { if (t.dataset.resolveAction) resolveAction(t.dataset.resolveAction, t.dataset.status); return; }
  if (state.view === 'remote') {
    if (t.id === 'v3-new-pairing') { createPairingCode(); return; }
    if (t.id === 'v3-save-relay') { localStorage.setItem('shall.v3.relay', $('#v3-relay-base').value.trim()); toast('Relay address saved on this device.'); return; }
    if (t.id === 'v3-copy-pair') { const base = ($('#v3-relay-base')?.value || localStorage.getItem('shall.v3.relay') || '').replace(/\/$/, ''); const url = `${base}/pair?code=${encodeURIComponent(state.remotePair?.code || '')}`; navigator.clipboard?.writeText(url).then(() => toast('Pairing URL copied.')).catch(() => toast('Clipboard unavailable — select the URL manually.')); return; }
    if (t.id === 'v3-open-pair') { const base = ($('#v3-relay-base')?.value || '').replace(/\/$/, ''); if (base) window.open(`${base}/pair?code=${encodeURIComponent(state.remotePair?.code || '')}`, '_blank', 'noopener'); return; }
    if (t.dataset.revokeDevice) { revokeDevice(t.dataset.revokeDevice); return; }
    if (t.id === 'v3-revoke-all-sessions') { revokeAllSessions(); return; }
    return;
  }
  if (state.view === 'plugins') {
    if (t.dataset.pluginTab) { setPluginsTab(t.dataset.pluginTab); return; }
    if (t.hasAttribute('data-plugin-discover-retry')) { reloadPluginExplorer().catch((error) => toast(pluginErrorMessage(error))); return; }
    if (t.dataset.pluginConnectionAction) { handlePluginConnectionClick(t); return; }
    if (t.dataset.pdAction) { handlePluginDiscoverClick(t); return; }
    if (t.hasAttribute('data-plugin-create')) { openPluginCreateModal(); return; }
    if (t.dataset.pluginEnable) { pluginAction(t.dataset.pluginEnable, 'enable'); return; }
    if (t.dataset.pluginDisable) { pluginAction(t.dataset.pluginDisable, 'disable'); return; }
    if (t.dataset.pluginSuspend) { pluginAction(t.dataset.pluginSuspend, 'suspend'); return; }
    if (t.dataset.pluginConfig) { pluginAction(t.dataset.pluginConfig, 'config'); return; }
    if (t.dataset.pluginRollback) { pluginAction(t.dataset.pluginRollback, 'rollback'); return; }
    if (t.dataset.pluginRemove) { pluginAction(t.dataset.pluginRemove, 'remove'); return; }
    return;
  }
  if (state.view === 'artifacts') {
    if (t.hasAttribute('data-artifact-new')) { openArtifactNewModal(); return; }
    if (t.dataset.artifactOpen) { openArtifactModal(t.dataset.artifactOpen); return; }
    return;
  }
  if (state.view === 'intelligence') {
    if (t.hasAttribute('data-proactive-policy-open')) { openProactivePolicyModal(); return; }
    if (t.hasAttribute('data-proactive-scan')) { post('/api/v1/intelligence/scan', state.projectId ? { projectId: state.projectId } : {}).then((r) => { toast(`Scan complete: ${r.created} new, ${r.updated} seen, ${r.resolved} resolved.`); return loadIntelligence(); }).catch((error) => toast(error.message)); return; }
    if (t.dataset.proactiveCreateAction) { if (!confirm('Create an Action Required review item from this proactive finding? No code or backlog work is changed automatically.')) return; post(`/api/v1/intelligence/findings/${encodeURIComponent(t.dataset.proactiveCreateAction)}/action`, state.projectId ? { projectId: state.projectId } : {}).then(() => loadIntelligence()).catch((error) => toast(error.message)); return; }
    if (t.dataset.proactiveOsNotify) { openProactiveOsNotifyModal(t.dataset.proactiveOsNotify); return; }
    if (t.dataset.proactiveWebhook) { openProactiveWebhookModal(t.dataset.proactiveWebhook); return; }
    if (t.dataset.proactiveResolveAction) { openProactiveActionModal(t.dataset.proactiveResolveAction); return; }
    if (t.dataset.proactiveReopenAction) { post(`/api/v1/action-items/${encodeURIComponent(t.dataset.proactiveReopenAction)}/reopen`, {}).then(() => loadIntelligence()).catch((error) => toast(error.message)); return; }
    if (t.dataset.proactiveSchedule === 'toggle') { api('/api/v1/intelligence/scan/status').then((scan) => post('/api/v1/intelligence/scan/schedule', { enabled: !scan.enabled })).then((next) => { toast(next.enabled ? 'Background scans resumed.' : 'Background scans paused.'); return loadIntelligence(); }).catch((error) => toast(error.message)); return; }
    if (t.dataset.proactiveSchedule === 'interval') { api('/api/v1/intelligence/scan/status').then((scan) => { const raw = prompt('Background scan interval in seconds (1–86400):', String(Math.max(1, Math.round(scan.intervalMs / 1000)))); if (raw == null || !raw.trim()) return null; const seconds = Number(raw); if (!Number.isFinite(seconds) || seconds < 1 || seconds > 86400) { toast('Interval must be between 1 and 86400 seconds.'); return null; } return post('/api/v1/intelligence/scan/schedule', { intervalMs: Math.round(seconds * 1000) }); }).then((next) => { if (next) { toast(`Background scan interval set to ${Math.round(next.intervalMs / 1000)}s.`); return loadIntelligence(); } }).catch((error) => toast(error.message)); return; }
    if (t.dataset.proactiveAction && t.dataset.proactiveId) { proactiveAction(t.dataset.proactiveId, t.dataset.proactiveAction); return; }
    return;
  }
  if (state.view === 'commercial') {
    if (t.hasAttribute('data-commercial-edition-new')) { openCommercialEditionModal(); return; }
    if (t.hasAttribute('data-commercial-plan-assign')) { openCommercialPlanModal(); return; }
    if (t.hasAttribute('data-commercial-override-new')) { openCommercialOverrideModal(); return; }
    if (t.dataset.commercialClear) { post('/api/v1/commercial/overrides/clear', { featureKey: t.dataset.commercialClear }).then(() => loadCommercial()).catch((error) => toast(error.message)); return; }
    return;
  }
  if (state.view === 'compute') {
    if (t.hasAttribute('data-compute-node-new')) { openComputeNodeModal(); return; }
    if (t.hasAttribute('data-compute-lease-new')) { openComputeLeaseModal(); return; }
    if (t.dataset.computeHeartbeat) { postCompute(`/api/v1/compute/nodes/${encodeURIComponent(t.dataset.computeHeartbeat)}/heartbeat`, { networkHealth: 'online' }, t.dataset.computeHeartbeat).then(() => loadCompute()).catch((error) => toast(error.message)); return; }
    if (t.dataset.computeRotate) { api(`/api/v1/compute/nodes/${encodeURIComponent(t.dataset.computeRotate)}/token`, { method: 'POST', body: '{}' }).then(async (node) => { saveComputeToken(node.id, node.workerToken); await loadCompute(); showComputeTokenModal(node.id, node.workerToken); }).catch((error) => toast(error.message)); return; }
    if (t.dataset.computeStatus && t.dataset.computeNode) {
      if (t.dataset.computeStatus === 'revoked' && !confirm('Revoke this compute node? Active leases will be expired and heartbeats will be refused.')) return;
      post(`/api/v1/compute/nodes/${encodeURIComponent(t.dataset.computeNode)}/status`, { status: t.dataset.computeStatus }).then(() => loadCompute()).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.computeRenew) { const lease = (state.computeLeases || []).find((l) => l.id === t.dataset.computeRenew); postCompute(`/api/v1/compute/leases/${encodeURIComponent(t.dataset.computeRenew)}/heartbeat`, { ttlSeconds: 900 }, lease?.nodeId).then(() => loadCompute()).catch((error) => toast(error.message)); return; }
    if (t.dataset.computeReceipt) { openComputeReceipt(t.dataset.computeReceipt); return; }
    if (t.dataset.computeRelease) { const lease = (state.computeLeases || []).find((l) => l.id === t.dataset.computeRelease); postCompute(`/api/v1/compute/leases/${encodeURIComponent(t.dataset.computeRelease)}/release`, { status: 'released' }, lease?.nodeId).then(() => loadCompute()).catch((error) => toast(error.message)); return; }
    if (t.hasAttribute('data-compute-recover')) { post('/api/v1/compute/leases/recover-expired', {}).then((r) => { toast(`Recovered ${r.recovered} expired lease(s).`); return loadCompute(); }).catch((error) => toast(error.message)); return; }
    return;
  }
  if (state.view === 'previews') {
    if (t.hasAttribute('data-preview-new')) { openPreviewNewModal(); return; }
    if (t.dataset.previewAction && t.dataset.previewId) {
      const { previewAction: action, previewId: id } = t.dataset;
      if (action === 'end') { if (!confirm('End this preview session? Control state will be closed.')) return; }
      post(`/api/v1/previews/${encodeURIComponent(id)}/${action}`, { actor: 'owner' }).then(() => loadPreviews()).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.previewInstruction) { const instruction = prompt('Instruction for the preview agent:'); if (!instruction || !instruction.trim()) return; post(`/api/v1/previews/${encodeURIComponent(t.dataset.previewInstruction)}/instructions`, { actor: 'owner', instruction: instruction.trim() }).then(() => loadPreviews()).catch((error) => toast(error.message)); return; }
    if (t.dataset.previewAnnotationAction) { if (!confirm('Create an Action Required review item from this preview annotation? No code is changed automatically.')) return; post(`/api/v1/previews/annotations/${encodeURIComponent(t.dataset.previewAnnotationAction)}/action`, { projectId: state.projectId }).then(() => loadPreviews()).catch((error) => toast(error.message)); return; }
    if (t.dataset.previewEditAnnotation) { const id = t.dataset.previewEditAnnotation; let found = null; for (const s of state.previews || []) for (const c of s.captures || []) for (const a of c.annotations || []) if (a.id === id) found = { captureId: c.id, annotation: a }; if (found) openPreviewAnnotateModal(found.captureId, found.annotation); return; }
    if (t.dataset.previewDeleteAnnotation) { if (!confirm('Delete this preview annotation? Linked annotation actions block deletion.')) return; api(`/api/v1/previews/annotations/${encodeURIComponent(t.dataset.previewDeleteAnnotation)}?projectId=${encodeURIComponent(state.projectId || '')}`, { method: 'DELETE' }).then(() => loadPreviews()).catch((error) => toast(error.message)); return; }
    if (t.dataset.previewAnnotate) { openPreviewAnnotateModal(t.dataset.previewAnnotate); return; }
    if (t.dataset.previewResolveAnnotation) { post(`/api/v1/previews/annotations/${encodeURIComponent(t.dataset.previewResolveAnnotation)}/status`, { projectId: state.projectId, status: 'resolved' }).then(() => loadPreviews()).catch((error) => toast(error.message)); return; }
    if (t.dataset.previewNavigate) { const s = (state.previews || []).find((x) => x.id === t.dataset.previewNavigate); const domain = s?.authorizedDomains?.[0] || ''; const defaultUrl = s?.currentUrl || (domain === location.hostname ? `${location.origin}/` : `https://${domain}/`); const url = prompt('Authorized URL to navigate the isolated preview browser to:', defaultUrl); if (!url || !url.trim()) return; post(`/api/v1/previews/${encodeURIComponent(t.dataset.previewNavigate)}/navigate`, { url: url.trim(), actor: 'owner' }).then((action) => { toast(`Preview navigated: ${action.title || action.finalUrl}`); return loadPreviews(); }).catch((error) => toast(error.message)); return; }
    if (t.dataset.previewClick) { const selector = prompt('CSS selector to click in the isolated preview browser:', 'body'); if (!selector || !selector.trim()) return; post(`/api/v1/previews/${encodeURIComponent(t.dataset.previewClick)}/click`, { selector: selector.trim(), actor: 'owner' }).then((action) => { toast(`Preview clicked: ${action.title || action.finalUrl}`); return loadPreviews(); }).catch((error) => toast(error.message)); return; }
    if (t.dataset.previewRun) { openPreviewRunModal(t.dataset.previewRun); return; }
    if (t.dataset.previewCapture) { openPreviewCaptureModal(t.dataset.previewCapture); return; }
    if (t.dataset.previewRevoke) { const why = prompt('Reason for revoking this preview (required):'); if (!why || !why.trim()) return; post(`/api/v1/previews/${encodeURIComponent(t.dataset.previewRevoke)}/revoke`, { actor: 'owner', reason: why.trim() }).then(() => loadPreviews()).catch((error) => toast(error.message)); return; }
    return;
  }
  if (state.view === 'design') {
    if (t.hasAttribute('data-design-new')) { openDesignSystemModal(); return; }
    if (t.dataset.designCss) { openDesignCss(t.dataset.designCss); return; }
    if (t.dataset.designContrast) { openDesignContrast(t.dataset.designContrast); return; }
    if (t.dataset.designCompare) { openDesignCompare(t.dataset.designCompare); return; }
    if (t.dataset.designToken) { openDesignTokenModal(t.dataset.designToken); return; }
    if (t.dataset.designComponent) { openDesignComponentModal(t.dataset.designComponent); return; }
    if (t.dataset.designAnnotation) { openDesignAnnotationModal(t.dataset.designAnnotation); return; }
    if (t.dataset.designResolve) { post(`/api/v1/design/annotations/${encodeURIComponent(t.dataset.designResolve)}/status`, { status: 'resolved' }).then(() => loadDesign()).catch((error) => toast(error.message)); return; }
    if (t.dataset.designApprove) { if (!confirm('Approve this design system? This records approval only; no source files are edited and no assets are published.')) return; post(`/api/v1/design/systems/${encodeURIComponent(t.dataset.designApprove)}/approve`, { actor: 'owner' }).then(() => loadDesign()).catch((error) => toast(error.message)); return; }
    return;
  }
  if (state.view === 'market') {
    if (t.hasAttribute('data-market-source-new')) { openMarketSourceModal(); return; }
    if (t.hasAttribute('data-market-observation-new')) { openMarketObservationModal(); return; }
    if (t.hasAttribute('data-market-snapshot-new')) { openMarketSnapshotModal(); return; }
    if (t.hasAttribute('data-market-snapshot-diff-run')) { runMarketSnapshotDiff(); return; }
    if (t.hasAttribute('data-market-intel-filter')) {
      state.marketIntelFilters = { trackKey: ($('#market-intel-track')?.value || '').trim(), competitor: ($('#market-intel-competitor')?.value || '').trim(), from: ($('#market-intel-from')?.value || '').trim(), to: ($('#market-intel-to')?.value || '').trim() };
      loadMarket().catch((error) => toast(error.message)); return;
    }
    if (t.hasAttribute('data-market-opportunity-new')) { openMarketOpportunityModal(); return; }
    if (t.dataset.marketReview) { post(`/api/v1/product-intelligence/observations/${encodeURIComponent(t.dataset.marketReview)}/review`, { verificationStatus: 'reviewed', reviewedBy: 'owner' }).then(() => loadMarket()).catch((error) => toast(error.message)); return; }
    if (t.dataset.marketDecision && t.dataset.marketOpp) {
      const why = prompt('Owner decision rationale (required):'); if (!why || !why.trim()) return;
      post(`/api/v1/product-intelligence/opportunities/${encodeURIComponent(t.dataset.marketOpp)}/decide`, { status: t.dataset.marketDecision, ownerDecision: why.trim(), decidedBy: 'owner' }).then(() => loadMarket()).catch((error) => toast(error.message)); return;
    }
    return;
  }
  if (state.view === 'outcomes') {
    if (t.hasAttribute('data-outcome-new')) { openOutcomeModal(); return; }
    if (t.hasAttribute('data-outcome-usage-new')) { openUsageModal(); return; }
    if (t.hasAttribute('data-outcome-capture-new')) { openOutcomeCaptureModal(); return; }
    return;
  }
  if (state.view === 'synthetic') {
    if (t.hasAttribute('data-synthetic-persona-new')) { openSyntheticPersonaModal(); return; }
    if (t.hasAttribute('data-synthetic-run-new')) { openSyntheticRunModal(); return; }
    if (t.dataset.syntheticResult) { openSyntheticResultModal(t.dataset.syntheticResult); return; }
    if (t.dataset.syntheticJourney) { openSyntheticJourneyModal(t.dataset.syntheticJourney).catch((error) => toast(error.message)); return; }
    return;
  }
  if (state.view === 'variants') {
    if (t.hasAttribute('data-variant-new')) { openVariantGroupModal(); return; }
    if (t.dataset.variantAdd) { openVariantAddModal(t.dataset.variantAdd); return; }
    if (t.dataset.variantMeasure) { openVariantMeasureModal(t.dataset.variantMeasure); return; }
    if (t.dataset.variantCompare) { compareVariants(t.dataset.variantCompare); return; }
    if (t.dataset.variantPreview) { openVariantPreview(t.dataset.variantPreview); return; }
    if (t.dataset.variantDiff) { openVariantDiff(t.dataset.variantDiff); return; }
    if (t.dataset.variantReadiness) { openVariantReadiness(t.dataset.variantReadiness); return; }
    if (t.dataset.variantPlan) { openVariantWorktreePlan(t.dataset.variantPlan); return; }
    if (t.dataset.variantSelect) {
      const why = prompt('Reason for selecting this variant (required):'); if (!why || !why.trim()) return;
      const g = (state.variantGroups || []).find((x) => x.variants.some((v) => v.id === t.dataset.variantSelect));
      if (!g) return;
      post(`/api/v1/variants/groups/${encodeURIComponent(g.id)}/select`, { variantId: t.dataset.variantSelect, reason: why.trim() }).then(() => { toast('Variant selected (recorded only; nothing merged).'); return loadVariants(); }).catch((error) => toast(error.message)); return;
    }
    return;
  }
  if (state.view === 'modelevolution') {
    if (t.hasAttribute('data-model-new')) { openModelReviewModal(); return; }
    if (t.dataset.modelMeasure) { openModelMeasureModal(t.dataset.modelMeasure); return; }
    if (t.dataset.modelEvaluate) {
      post(`/api/v1/model-evolution/reviews/${encodeURIComponent(t.dataset.modelEvaluate)}/evaluate`, {}).then((r) => { toast('Evaluation: ' + r.recommendation); return loadModelEvolution(); }).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.modelPromote) {
      if (!confirm('Promote this challenger to the recorded champion for its task category? The previous champion is retained for rollback. Promoted champions can be preferred by the router when live-eligible for the matching category; this does not download/remove models or guarantee routing.')) return;
      post(`/api/v1/model-evolution/reviews/${encodeURIComponent(t.dataset.modelPromote)}/promote`, { actor: 'owner' }).then(() => { toast('Challenger promoted with rollback history.'); return loadModelEvolution(); }).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.modelRollback) {
      const why = prompt('Reason for rolling back to the previous champion (required):'); if (!why || !why.trim()) return;
      post(`/api/v1/model-evolution/champions/${encodeURIComponent(t.dataset.modelRollback)}/rollback`, { actor: 'owner', reason: why.trim() }).then(() => { toast('Rolled back to previous champion.'); return loadModelEvolution(); }).catch((error) => toast(error.message)); return;
    }
    return;
  }
  if (state.view === 'templates') {
    if (t.dataset.templatePreview) { templatePreview(t.dataset.templatePreview); return; }
    if (t.dataset.templateScaffold) { templateScaffold(t.dataset.templateScaffold); return; }
    if (t.dataset.templateUse) { useTemplate(t.dataset.templateUse); return; }
    return;
  }
  if (state.view === 'challenger') {
    if (t.hasAttribute('data-challenge-new')) { openChallengeModal(); return; }
    if (t.dataset.challengePoint) { openChallengePointModal(t.dataset.challengePoint); return; }
    if (t.dataset.challengeSubmit) {
      const reviewer = prompt('Independent reviewer name:', 'independent-reviewer'); if (!reviewer || !reviewer.trim()) return;
      const independence = prompt('Independence statement (why the reviewer has no authoring role):'); if (!independence || !independence.trim()) return;
      post(`/api/v1/challenger/reviews/${encodeURIComponent(t.dataset.challengeSubmit)}/submit`, { reviewer: reviewer.trim(), independenceStatement: independence.trim() }).then(() => loadChallenges()).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.challengeDecide) {
      const outcome = prompt('Owner decision: adopt, reject, revise or defer', 'revise'); if (!outcome || !['adopt','reject','revise','defer'].includes(outcome.trim())) { toast('Outcome must be adopt, reject, revise or defer.'); return; }
      const conditions = prompt('Conditions / known risks for this decision (optional):', '');
      post(`/api/v1/challenger/reviews/${encodeURIComponent(t.dataset.challengeDecide)}/decide`, { outcome: outcome.trim(), decidedBy: 'owner', conditions: conditions && conditions.trim() ? conditions.trim() : null }).then(() => loadChallenges()).catch((error) => toast(error.message)); return;
    }
    return;
  }
  if (state.view === 'graph') {
    if (t.hasAttribute('data-graph-preview')) { previewGraphIndex(); return; }
    if (t.hasAttribute('data-graph-index')) {
      const mode = $('#graph-index-mode')?.value === 'full' ? 'full' : 'incremental';
      post('/api/v1/context-graph/index', { projectId: state.projectId, mode }).then((r) => {
        const cn = r.changes?.nodes || {}; const ce = r.changes?.edges || {};
        toast(`Indexed ${r.nodesSeen} nodes and ${r.edgesSeen} edges (${mode}): nodes +${cn.created ?? 0}/~${cn.updated ?? 0}/=${cn.unchanged ?? 0}; edges +${ce.created ?? 0}/~${ce.updated ?? 0}/=${ce.unchanged ?? 0}.`);
        return loadGraph();
      }).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.graphImpact) {
      api(`/api/v1/context-graph/impact?projectId=${encodeURIComponent(state.projectId)}&nodeId=${encodeURIComponent(t.dataset.graphImpact)}&depth=2`).then((r) => {
        openModal(`<h2 id="v3-modal-title">Impact analysis</h2><p>Observed links are derived from canonical records; inferred links are explicit hypotheses and not proven dependencies.</p><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:10px;max-height:55vh;overflow:auto;">${esc(JSON.stringify({ root: r.root.label, affectedNodes: r.affectedNodes.map((n) => ({ label: n.label, nodeType: n.nodeType, via: n.via })), edges: r.edges.map((e) => ({ from: e.fromLabel, relation: e.relation, to: e.toLabel, provenance: e.provenance, confidence: e.confidence })), provenanceSummary: r.provenanceSummary, excludedStaleEdges: r.excludedStaleEdges, note: r.note }, null, 2))}</pre><div class="form-actions"><button class="btn primary" id="graph-impact-close">Close</button></div>`);
        $('#graph-impact-close').onclick = closeModal;
      }).catch((error) => toast(error.message)); return;
    }
    return;
  }
  if (state.view === 'specs') {
    if (t.hasAttribute('data-spec-new')) { openSpecModal(); return; }
    if (t.dataset.specTransition) {
      const id = t.dataset.specTransition; const to = document.querySelector(`[data-spec-to="${id}"]`)?.value; if (!to) return;
      const body = { to, projectId: state.projectId };
      if (to === 'VERIFY') { const ev = prompt('Evidence for verifying this specification (required):'); if (!ev || !ev.trim()) return; body.evidence = ev.trim(); }
      post(`/api/v1/specs/${encodeURIComponent(id)}/transition`, body).then(() => loadSpecs()).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.specMission) {
      if (!confirm('Create a draft mission from only the approved owner_requested scope? Suggestions, assumptions and unresolved decisions are not promoted.')) return;
      post(`/api/v1/specs/${encodeURIComponent(t.dataset.specMission)}/mission`, { projectId: state.projectId, actor: 'owner' }).then((r) => { toast('Mission created: ' + r.mission.id); return loadSpecs(); }).catch((error) => toast(error.message)); return;
    }
    return;
  }
  if (state.view === 'memory') {
    if (t.hasAttribute('data-memory-new')) { openMemoryModal(); return; }
    if (t.hasAttribute('data-memory-export')) { runMemoryExport(); return; }
    if (t.hasAttribute('data-memory-import-open')) { openMemoryImportModal(); return; }
    if (t.hasAttribute('data-memory-search')) { runMemorySearch(); return; }
    if (t.dataset.memoryApprove) { post(`/api/v1/memory/${encodeURIComponent(t.dataset.memoryApprove)}/approve`, { reason: 'Owner approved from Memory view' }).then(() => loadMemory()).catch((error) => toast(error.message)); return; }
    if (t.dataset.memoryReject) {
      const why = prompt('Reason for rejecting this proposed memory (required):'); if (!why || !why.trim()) return;
      post(`/api/v1/memory/${encodeURIComponent(t.dataset.memoryReject)}/reject`, { reason: why.trim() }).then(() => loadMemory()).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.memoryPin) {
      const m = (state.memories || []).find((x) => x.id === t.dataset.memoryPin); if (!m) return;
      patch('/api/v1/memory/' + encodeURIComponent(m.id), { pinned: !m.pinned }).then(() => loadMemory()).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.memoryDelete) {
      if (!confirm('Soft-delete this memory? Version history stays intact and it will no longer apply.')) return;
      post(`/api/v1/memory/${encodeURIComponent(t.dataset.memoryDelete)}/delete`, {}).then(() => loadMemory()).catch((error) => toast(error.message)); return;
    }
    return;
  }
  if (state.view === 'autopilot') {
    if (t.hasAttribute('data-autopilot-analyze')) {
      post('/api/v1/autopilot/analyze', { projectId: state.projectId }).then((r) => { toast(`Analysis complete: ${r.gapCount} gap(s) found.`); return loadAutopilot(); }).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.autopilotQueue) { openAutopilotQueueModal(t.dataset.autopilotQueue); return; }
    if (t.dataset.autopilotGapVerify) {
      const ev = prompt('Evidence that this gap is resolved (required):'); if (ev && ev.trim()) autopilotGap(t.dataset.autopilotGapVerify, { status: 'verified', evidence: ev.trim() }, 'Gap independently verified.'); return;
    }
    if (t.dataset.autopilotGapDismiss) { autopilotGap(t.dataset.autopilotGapDismiss, { status: 'dismissed' }, 'Gap dismissed.'); return; }
    if (t.dataset.autopilotStop) {
      const why = prompt('Reason for stopping this autopilot run (required):'); if (!why || !why.trim()) return;
      post(`/api/v1/autopilot/runs/${encodeURIComponent(t.dataset.autopilotStop)}/stop`, { reason: why.trim() }).then(() => loadAutopilot()).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.autopilotPlan) {
      api(`/api/v1/autopilot/runs/${encodeURIComponent(t.dataset.autopilotPlan)}/plan`).then((p) => { openModal(`<h2 id="v3-modal-title">Bounded corrective plan</h2><p>Plan only — not executed. No additional spending; independent verification required.</p><pre style="white-space:pre-wrap;font-size:11px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:10px;max-height:55vh;overflow:auto;">${esc(JSON.stringify(p.correctivePlan, null, 2))}</pre><div class="form-actions"><button class="btn primary" id="plan-close">Close</button></div>`); $('#plan-close').onclick = closeModal; }).catch((error) => toast(error.message)); return;
    }
    return;
  }
  if (state.view === 'handoffs') {
    if (t.hasAttribute('data-handoff-new')) { openHandoffModal(); return; }
    if (t.dataset.handoffClaim) {
      const agent = prompt('Agent claiming execution ownership:'); if (!agent || !agent.trim()) return;
      post(`/api/v1/context-handoffs/${encodeURIComponent(t.dataset.handoffClaim)}/claim`, { agent: agent.trim() }).then(() => loadHandoffs()).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.handoffVerify) {
      api(`/api/v1/context-handoffs/${encodeURIComponent(t.dataset.handoffVerify)}/verify`).then((r) => toast(r.valid ? 'Package hash verified; required fields present.' : 'Package verification failed: ' + (r.missingFields.join(', ') || 'hash mismatch'))).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.handoffRevoke) {
      const why = prompt('Reason for revoking this handoff (required):'); if (!why || !why.trim()) return;
      post(`/api/v1/context-handoffs/${encodeURIComponent(t.dataset.handoffRevoke)}/revoke`, { reason: why.trim() }).then(() => loadHandoffs()).catch((error) => toast(error.message)); return;
    }
    return;
  }
  if (state.view === 'reality') {
    if (t.hasAttribute('data-reality-new')) { openRealityModal(); return; }
    if (t.dataset.realityEvidence) { openRealityEvidenceModal(t.dataset.realityEvidence); return; }
    if (t.dataset.realityReceiptNew) { openRealityReceiptModal(t.dataset.realityReceiptNew); return; }
    if (t.dataset.realityReceipts) { openRealityReceiptsModal(t.dataset.realityReceipts); return; }
    if (t.dataset.realityRevision) {
      const rev = prompt('New source revision:'); if (rev && rev.trim()) realityPost(`/api/v1/reality/capabilities/${encodeURIComponent(t.dataset.realityRevision)}/revision`, { revision: rev.trim() }, 'Revision updated; earlier evidence is now stale until re-verified.');
      return;
    }
    if (t.dataset.realityIncident) {
      const st = prompt('Incident state: degraded or regressed', 'degraded'); if (!st || !['degraded','regressed'].includes(st.trim())) return;
      const why = prompt('Reason for incident (required):'); if (!why || !why.trim()) return;
      realityPost(`/api/v1/reality/capabilities/${encodeURIComponent(t.dataset.realityIncident)}/incident`, { state: st.trim(), reason: why.trim() }, 'Incident recorded.'); return;
    }
    if (t.dataset.realityClear) { realityPost(`/api/v1/reality/capabilities/${encodeURIComponent(t.dataset.realityClear)}/clear-incident`, {}, 'Incident cleared; state recomputed from evidence.'); return; }
    return;
  }
  if (state.view === 'missions') {
    if (t.hasAttribute('data-mission-new')) { openMissionModal(); return; }
    if (t.dataset.missionAuthorize) { openMissionAuthorizeModal(t.dataset.missionAuthorize); return; }
    if (t.dataset.missionAddSteps) { openMissionQueueStepsModal(t.dataset.missionAddSteps); return; }
    if (t.dataset.missionSubmit) { openMissionSubmitModal(t.dataset.missionId, t.dataset.missionSubmit, missionActorFromCard(t)); return; }
    if (t.dataset.missionVerify) { openMissionVerifyModal(t.dataset.missionId, t.dataset.missionVerify, missionActorFromCard(t)); return; }
    if (t.dataset.missionStop) { openMissionStopModal(t.dataset.missionStop, missionActorFromCard(t)); return; }
    if (t.dataset.missionEscalate) { openMissionEscalateModal(t.dataset.missionId, missionActorFromCard(t), t.dataset.missionEscalate); return; }
    if (t.dataset.missionEscalateMission) { openMissionEscalateModal(t.dataset.missionEscalateMission, missionActorFromCard(t), ''); return; }
    if (t.dataset.missionResolve) { openMissionResolveModal(t.dataset.missionId, t.dataset.missionResolve, missionActorFromCard(t)); return; }
    if (t.dataset.missionAssign) {
      const missionId = t.dataset.missionId; const stepKey = t.dataset.missionAssign;
      const card = t.closest('[data-mission-exec-card]');
      const select = Array.from(card?.querySelectorAll('[data-mission-assignee]') || []).find((s) => s.dataset.missionAssignee === stepKey);
      const assignee = select?.value || '';
      const aid = (state.missions || []).find((m) => m.id === missionId)?.execution?.authorization?.id;
      if (!assignee) { toast('Choose a declared workforce assignee first.'); return; }
      if (!aid) { toast('Execution is not owner-authorized.'); return; }
      post(`/api/v1/missions/${encodeURIComponent(missionId)}/execution/steps/${encodeURIComponent(stepKey)}/assign`, { assignee, actor: missionActorFromCard(t), authorizationId: aid, projectId: state.projectId }).then(() => loadMissions()).then(() => toast('Step assigned.')).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.missionStart) {
      const missionId = t.dataset.missionId; const stepKey = t.dataset.missionStart;
      const aid = (state.missions || []).find((m) => m.id === missionId)?.execution?.authorization?.id;
      if (!aid) { toast('Execution is not owner-authorized.'); return; }
      post(`/api/v1/missions/${encodeURIComponent(missionId)}/execution/steps/${encodeURIComponent(stepKey)}/start`, { actor: missionActorFromCard(t), authorizationId: aid, projectId: state.projectId }).then(() => loadMissions()).then(() => toast('Step started.')).catch((error) => toast(error.message)); return;
    }
    if (t.dataset.missionTransition) {
      const id = t.dataset.missionTransition;
      const to = document.querySelector(`[data-mission-to="${id}"]`)?.value;
      if (to) missionTransition(id, to); return;
    }
    if (t.dataset.missionReplan) { missionReplan(t.dataset.missionReplan); return; }
    return;
  }
  if (state.view === 'objectives') {
    if (t.hasAttribute('data-objective-new')) { openObjectiveModal(); return; }
    return;
  }
  if (state.view === 'verify') {
    if (t.hasAttribute('data-verify-new')) { openVerificationModal(); return; }
    return;
  }
  if (state.view === 'traceability') return;
  if (state.view === 'settings' || state.auth.settingsOpen) {
    if (t.id === 'v3-settings-search-clear' || t.dataset.settingsSearchClear !== undefined) { clearSettingsSearch(); return; }
    if (t.dataset.updateAction) { handleUpdateCenterClick(t); return; }
    if (t.dataset.logoMotionSet) { applyLogoMotionPreference(t.dataset.logoMotionSet); return; }
    if (t.dataset.localeSet) { applyLocale(t.dataset.localeSet, { persist: true }); return; }
    if (t.dataset.themeSet) { applyTheme(t.dataset.themeSet); renderSettings(); return; }
    if (t.dataset.modeSet) { changeMode(t.dataset.modeSet); return; }
    if (t.id === 'v3-diagnose') { diagnoseShall(); return; }
    if (t.id === 'v3-runtime-diagnostics') { openRuntimeDiagnostics(); return; }
    if (t.id === 'v3-reload') { location.reload(); return; }
  }
}
function handleViewChange(e) {
  const t = e.target;
  if (t.id === 'v3-auto-lock') { setAutoLockMinutes(t.value); return; }
  if (t.dataset && t.dataset.missionActor) { state.missionActors = state.missionActors || {}; state.missionActors[t.dataset.missionActor] = t.value; return; }
  if (t.dataset.proactivePolicyId) { patch(`/api/v1/intelligence/findings/${encodeURIComponent(t.dataset.proactivePolicyId)}/policy`, { policy: t.value }).then(() => loadIntelligence()).catch((error) => toast(error.message)); return; }
  if (t.dataset.movePrompt) { const id = t.dataset.movePrompt; patch(`/api/v1/prompts/${id}/backlog`, { projectId: state.projectId, backlogId: t.value }).then(() => loadBacklog()).catch((err) => toast(err.message)); return; }
  if (t.dataset.priorityPrompt) { const id = t.dataset.priorityPrompt; patch(`/api/v1/prompts/${id}/priority`, { projectId: state.projectId, priority: t.value }).then(() => loadBacklog()).catch((err) => toast(err.message)); return; }
  if (t.dataset.selectPrompt) {
    if (t.checked) state.backlogSelected.add(t.dataset.selectPrompt); else state.backlogSelected.delete(t.dataset.selectPrompt);
    renderBacklog(); return;
  }
  if (t.id === 'v3-backlog-q') { state.backlogQuery = t.value; renderBacklog(); const q = $('#v3-backlog-q'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } return; }
  if (t.id === 'v3-progress-q') { state.progressQuery = t.value.trim(); loadProgress().catch((err) => toast(err.message)); return; }
}
async function promptAction(action, id, question) {
  if (!confirm(question)) return;
  try { await post(`/api/v1/prompts/${encodeURIComponent(id)}/${action}`, { projectId: state.projectId }); toast('Updated.'); if (state.view === 'backlog') await loadBacklog(); else if (state.view === 'progress') await loadProgress(); }
  catch (error) { toast(error.message); }
}
async function bulkCancel() {
  const ids = [...state.backlogSelected]; if (!ids.length) return;
  if (!confirm(`Cancel ${ids.length} selected prompt${ids.length === 1 ? '' : 's'}? Running work will be asked to stop cooperatively.`)) return;
  let ok = 0; for (const id of ids) { try { await post(`/api/v1/prompts/${id}/cancel`, { projectId: state.projectId }); ok++; } catch { /* report count below */ } }
  state.backlogSelected.clear(); await loadBacklog(); toast(`${ok} of ${ids.length} cancellation request(s) accepted.`);
}
async function bulkChange(kind) {
  const ids = [...state.backlogSelected]; if (!ids.length) return;
  if (kind === 'priority') {
    const value = prompt('New priority for selected prompts: low, medium, high or critical', 'high'); if (!value || !['low','medium','high','critical'].includes(value)) return;
    let ok = 0; for (const id of ids) { try { await patch(`/api/v1/prompts/${id}/priority`, { projectId: state.projectId, priority: value }); ok++; } catch { /* count */ } }
    state.backlogSelected.clear(); await loadBacklog(); toast(`${ok} prompt(s) updated.`);
  } else if (kind === 'move') {
    const options = state.backlogs.filter((b) => !b.archivedAt).map((b) => `${b.id} — ${b.name}`).join('\n');
    const id = prompt('Move selected prompts to which backlog id?\n\n' + options, state.backlogs[0]?.id || 'bl_general'); if (!id) return;
    let ok = 0; for (const promptId of ids) { try { await patch(`/api/v1/prompts/${promptId}/backlog`, { projectId: state.projectId, backlogId: id }); ok++; } catch { /* count */ } }
    state.backlogSelected.clear(); await loadBacklog(); toast(`${ok} prompt(s) moved.`);
  }
}
async function revokeDevice(id) {
  if (!confirm('Revoke this device? Its signed requests and browser sessions stop working immediately.')) return;
  try { await post(`/api/v1/devices/${encodeURIComponent(id)}/revoke`, {}); await loadRemote(); toast('Device revoked.'); } catch (error) { toast(error.message); }
}
async function revokeAllSessions() {
  if (!confirm('Revoke all remote browser sessions? Paired devices will need to pair again; signed device agents keep their own device credentials until revoked.')) return;
  try { const r = await post('/api/v1/remote/revoke-all', {}); toast(`Revoked ${r.revokedSessions} remote session(s).`); await loadRemote(); } catch (error) { toast(error.message); }
}

// ---------------------------------------------------------------------------
// Plugins & artifacts
// ---------------------------------------------------------------------------
function openPluginCreateModal() {
  const perms = ['project:read', 'prompt:write', 'backlog:write', 'progress:write', 'artifact:write', 'notification:send', 'network:loopback', 'files:project-read', 'config:read', 'ui:panel'];
  openModal(`<h2 id="v3-modal-title">Create a plugin manifest</h2><p>Guided owner builder for a validated manifest. It installs disabled; review requested permissions before enabling. Arbitrary plugin code is not executed by this registry.</p>
    <div class="form-row"><label for="plug-id">Plugin id</label><input class="input" id="plug-id" placeholder="my-failed-ci-monitor" maxlength="64" /></div>
    <div class="form-row"><label for="plug-name">Display name</label><input class="input" id="plug-name" placeholder="Failed CI monitor" maxlength="120" /></div>
    <div class="form-row"><label for="plug-version">Version</label><input class="input" id="plug-version" value="1.0.0" maxlength="40" /></div>
    <div class="form-row"><label for="plug-type">Type</label><select class="select" id="plug-type"><option value="automation">Automation</option><option value="tool">Tool</option><option value="workflow">Workflow</option><option value="integration">Integration</option><option value="notification">Notification</option><option value="repository">Repository</option><option value="response-renderer">Response renderer</option><option value="skills-prompts">Skills &amp; prompts</option></select></div>
    <div class="form-row"><label for="plug-desc">Description</label><input class="input" id="plug-desc" placeholder="What should it do?" maxlength="500" /></div>
    <fieldset style="border:1px solid var(--line);border-radius:10px;padding:9px 11px;margin:11px 0;"><legend class="small muted">Requested permissions (explicit)</legend>${perms.map((p) => `<label class="small" style="display:inline-flex;align-items:center;gap:4px;margin:3px 9px 3px 0;"><input type="checkbox" value="${p}" class="plug-perm" /> <code>${p}</code></label>`).join('')}</fieldset>
    <div class="form-actions"><button class="btn" id="plug-cancel">Cancel</button><button class="btn primary" id="plug-save">Install disabled</button></div>`);
  $('#plug-cancel').onclick = closeModal;
  $('#plug-save').onclick = async () => {
    const manifest = {
      id: $('#plug-id').value.trim(), name: $('#plug-name').value.trim(), version: $('#plug-version').value.trim(),
      type: $('#plug-type').value, description: $('#plug-desc').value.trim() || null, publisher: 'owner', apiVersion: '1',
      permissions: $$('.plug-perm:checked').map((x) => x.value),
    };
    try { await post('/api/v1/plugins/install', { manifest, source: 'owner-created' }); closeModal(); await loadPlugins(); toast('Plugin manifest installed disabled. Review its permissions before enabling.'); }
    catch (error) { toast(error.message); }
  };
  $('#plug-id').focus();
}
async function pluginAction(id, action) {
  const p = state.plugins.find((x) => x.id === id); if (!p) return;
  try {
    if (action === 'enable') {
      if (p.permissions.length && !confirm(`Enable “${p.name}”?\n\nRequested permissions:\n${p.permissions.join('\n')}\n\nOnly continue if each permission is appropriate for your workspace.`)) return;
      await post(`/api/v1/plugins/${encodeURIComponent(id)}/enable`, { acknowledgePermissions: true });
    } else if (action === 'disable' || action === 'suspend') {
      await post(`/api/v1/plugins/${encodeURIComponent(id)}/${action}`, {});
    } else if (action === 'remove') {
      if (!confirm(`Remove plugin “${p.name}”? Its registered versions and configuration will be deleted.`)) return;
      await api(`/api/v1/plugins/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } else if (action === 'config') {
      const raw = prompt('Plugin configuration (JSON object). Secrets are never accepted or stored here:', JSON.stringify(p.config || {}, null, 2));
      if (raw == null) return; let parsed; try { parsed = JSON.parse(raw); } catch { toast('Configuration must be valid JSON.'); return; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { toast('Configuration must be a JSON object.'); return; }
      await patch(`/api/v1/plugins/${encodeURIComponent(id)}/config`, { config: parsed });
    } else if (action === 'rollback') {
      const version = prompt(`Roll back “${p.name}” to which version?\nAvailable: ${p.versions.map((v) => v.version).join(', ')}`, p.versions.length > 1 ? p.versions[p.versions.length - 2].version : '');
      if (!version) return;
      await post(`/api/v1/plugins/${encodeURIComponent(id)}/rollback`, { version });
    }
    await loadPlugins(); toast('Plugin registry updated.');
  } catch (error) { toast(error.message); }
}
function openArtifactNewModal() {
  openModal(`<h2 id="v3-modal-title">New artifact</h2><p>Store a report or output with an immutable version history. Download and preview stay inside the authenticated workspace.</p>
    <div class="form-row"><label for="art-title">Title</label><input class="input" id="art-title" placeholder="Backup verification report" maxlength="240" /></div>
    <div class="form-row"><label for="art-kind">Kind</label><select class="select" id="art-kind"><option value="document">Document</option><option value="markdown-report">Markdown report</option><option value="specification">Specification</option><option value="test-report">Test report</option><option value="plan">Plan</option><option value="diagram">Diagram</option><option value="code">Code</option><option value="data">Data</option></select></div>
    <div class="form-row"><label for="art-desc">Description</label><input class="input" id="art-desc" placeholder="Optional summary" maxlength="500" /></div>
    <div class="form-row"><label for="art-content">Content (text/Markdown)</label><textarea class="input" id="art-content" rows="10" placeholder="Artifact content…"></textarea></div>
    <div class="form-actions"><button class="btn" id="art-cancel">Cancel</button><button class="btn primary" id="art-save">Create artifact</button></div>`);
  $('#art-cancel').onclick = closeModal;
  $('#art-save').onclick = async () => {
    const body = { title: $('#art-title').value.trim(), kind: $('#art-kind').value, description: $('#art-desc').value.trim() || null, content: $('#art-content').value, projectId: state.projectId || null, createdBy: 'owner' };
    if (!body.title) { toast('Title is required.'); return; }
    try { await post('/api/v1/artifacts', body); closeModal(); await loadArtifacts(); toast('Artifact created.'); } catch (error) { toast(error.message); }
  };
  $('#art-title').focus();
}
async function openArtifactModal(id) {
  try {
    const artifact = await api(`/api/v1/artifacts/${encodeURIComponent(id)}` + projectQuery());
    const older = (artifact.versions || []).filter((v) => v.version !== artifact.currentVersion);
    openModal(`<h2 id="v3-modal-title">${esc(artifact.title)}</h2><p>${esc(artifact.kind)} · version ${esc(artifact.currentVersion)} · ${esc(artifact.mime)} · updated ${esc(fmtTime(artifact.updatedAt))}</p>
      <pre class="artifact-preview" dir="auto">${esc(artifact.content || '')}</pre>
      <div class="row" style="margin-top:10px;"><a class="btn small" href="/api/v1/artifacts/${encodeURIComponent(id)}/download${projectQuery()}">Download</a>${older.length ? older.slice().reverse().map((v) => `<button class="btn small" data-artifact-restore="${esc(id)}" data-version="${v.version}">Restore v${v.version}</button>`).join('') : ''}<button class="btn small ghost" id="art-close">Close</button></div>
      <div class="muted small" style="margin-top:8px;">History: ${(artifact.versions || []).map((v) => `v${v.version} (${esc(String(v.createdAt).slice(0, 10))})`).join(' · ')}</div>`);
    $('#art-close').onclick = closeModal;
    $$('[data-artifact-restore]', $('#v3-modal-box')).forEach((b) => { b.onclick = async () => { if (!confirm(`Restore version ${b.dataset.version}? This creates a new version; history is preserved.`)) return; try { await post(`/api/v1/artifacts/${encodeURIComponent(id)}/restore`, { version: Number(b.dataset.version), projectId: state.projectId || null }); closeModal(); await loadArtifacts(); toast('Artifact restored as a new version.'); } catch (e) { toast(e.message); } }; });
  } catch (error) { toast(error.message); }
}

// ---------------------------------------------------------------------------
// Static event binding
// ---------------------------------------------------------------------------
// Old harnesses without the sidebar model only get the legacy strips. In the
// browser the unified sidebar uses delegated listeners bound by ensureSidebarUi.
function bindLegacySidebarStatic() {
  $('#v3-new-chat').addEventListener('click', newChat);
  $('#v3-search-open').addEventListener('click', openPalette);
  $('#v3-primary-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-primary-tab]'); if (b) activatePrimaryTab(b.dataset.primaryTab); });
  const headerTabs = $('#v3-header-tabs');
  if (headerTabs) headerTabs.addEventListener('click', (e) => { const b = e.target.closest('[data-primary-tab]'); if (b) activatePrimaryTab(b.dataset.primaryTab); });
  const workspaceSelect = $('#v3-workspace-select');
  if (workspaceSelect) workspaceSelect.addEventListener('change', (e) => chooseWorkspaceExplicitly(e.target.value));
  $('#v3-nav').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) setView(b.dataset.view); });
  $('#v3-bottom').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) setView(b.dataset.view); });
  $('#v3-projects').addEventListener('click', (e) => { const b = e.target.closest('[data-project-id]'); if (b) selectProject(b.dataset.projectId); });
  $('#v3-conversations').addEventListener('click', (e) => {
    const menu = e.target.closest('[data-conversation-menu]'); if (menu) { openConversationMenu(menu.dataset.conversationMenu); return; }
    const open = e.target.closest('[data-open-conversation]'); if (open) openConversation(open.dataset.openConversation);
  });
}
function bindStatic() {
  bindQueueUi();
  if (!sidebarModelAvailable()) bindLegacySidebarStatic();
  $('#v3-palette-open').addEventListener('click', openPalette);
  $('#v3-collapse').addEventListener('click', () => {
    if (innerWidth <= 980) closeSidebar('dismiss');
    else if (sidebarModelAvailable()) toggleSidebarRail();
    else { const a = $('#v3-app'); a.classList.toggle('collapsed'); localStorage.setItem('shall.v3.collapsed', a.classList.contains('collapsed') ? '1' : '0'); }
  });
  $('#v3-menu').addEventListener('click', openSidebar);
  $('#v3-scrim').addEventListener('click', () => closeSidebar('dismiss'));
  const legacyThemeToggle = $('#v3-theme-toggle');
  if (legacyThemeToggle && legacyThemeToggle.hidden !== true && typeof legacyThemeToggle.addEventListener === 'function') {
    legacyThemeToggle.addEventListener('click', () => { applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); if (state.view === 'settings') renderSettings(); });
  }
  const systemThemeQuery = matchMedia('(prefers-color-scheme: dark)'); systemThemeQuery.addEventListener?.('change', () => { if (document.documentElement.dataset.themePreference === 'system') applyTheme('system', { persist: false }); });
  $('#v3-project-select').addEventListener('change', (e) => selectProject(e.target.value));
  $('#v3-mode-select').addEventListener('change', (e) => changeMode(e.target.value));
  $('#v3-agent-select').addEventListener('change', () => { syncToolsForRoute(); });
  $('#v3-panel-toggle').addEventListener('click', togglePanel);
  $('#v3-panel-close').addEventListener('click', togglePanel);
  $('#v3-send').addEventListener('click', sendPrompt);
  $('#v3-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendPrompt(); } });
  $('#v3-input').addEventListener('input', () => { autosize(); saveDraft(); });
  $('#v3-files').addEventListener('change', (e) => { state.pendingFiles.push(...e.target.files); e.target.value = ''; renderAttachChips(); });
  $('#v3-mode').addEventListener('change', (e) => toast(MODE_HELP[e.target.value] || ''));
  $('#v3-queue-mode').addEventListener('change', (e) => { $('#v3-schedule-row').hidden = false; $('#v3-schedule-at').style.display = e.target.value === 'schedule' ? '' : 'none'; });
  window.addEventListener('popstate', () => { handlePopState().catch((error) => showNavigationError(error)); });
  const modalBox = $('#v3-modal-box');
  if (modalBox) modalBox.addEventListener('click', handleModalGoalClick);
  const viewEl = $('#v3-view');
  viewEl.addEventListener('click', handleViewClick);
  viewEl.addEventListener('change', handleViewChange);
  viewEl.addEventListener('keydown', (e) => {
    if (handlePluginDiscoverKeydown(e)) return;
    if (state.view === 'settings' && handleSettingsSearchKeydown(e)) return;
    if (state.view === 'settings' && updatesController && e.key === 'Escape' && updatesController.handleKey(e.key)) e.preventDefault();
  });
  viewEl.addEventListener('input', (e) => {
    if (handlePluginDiscoverInput(e)) return;
    if (state.view === 'settings' && e.target.id === 'v3-settings-search') { setSettingsSearchQuery(e.target.value, { focus: true }); return; }
    if (e.target.id === 'v3-backlog-q') { state.backlogQuery = e.target.value; clearTimeout(handleViewChange._t); handleViewChange._t = setTimeout(() => { const v = $('#v3-view'); if (state.view === 'backlog') renderBacklog(); }, 180); }
  });
  viewEl.addEventListener('toggle', (e) => {
    const details = e.target.closest?.('details[data-progress-id]'); if (!details || state.view !== 'progress') return;
    const id = details.dataset.progressId;
    if (details.open) { state.progressExpanded.add(id); saveExpanded(); loadProgressDetail(id, { silent: true }); }
    else { state.progressExpanded.delete(id); saveExpanded(); }
  }, true);
  viewEl.addEventListener('click', (e) => {
    const remove = e.target.closest('[data-remove-file]'); if (remove) { state.pendingFiles.splice(Number(remove.dataset.removeFile), 1); renderAttachChips(); }
  });
  // w62 shell quick controls live outside #v3-view (sidebar side-head), so the
  // delegated handler is document-wide. Native buttons activate through click;
  // keydown covers non-button hosts (Enter/Space) without double-toggling.
  document.addEventListener('click', (e) => {
    const target = e && e.target;
    if (!target || typeof target.closest !== 'function') return;
    const themeButton = target.closest('[data-quick-theme]');
    if (themeButton) { if (activateQuickTheme(themeButton)) e.preventDefault?.(); return; }
    const localeButton = target.closest('[data-quick-locale]');
    if (localeButton) { if (activateQuickLocale(localeButton)) e.preventDefault?.(); return; }
  });
  document.addEventListener('keydown', (e) => { handleQuickControlKeydown(e); });
  // modal/palette backdrop + Escape
  $('#v3-modal').addEventListener('click', (e) => { if (e.target.id === 'v3-modal') closeModal(); });
  $('#v3-modal').addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const box = $('#v3-modal-box');
    const focusables = [...box.querySelectorAll('button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
    if (!focusables.length) { e.preventDefault(); box.focus(); return; }
    const first = focusables[0]; const last = focusables[focusables.length - 1]; const active = document.activeElement;
    if (e.shiftKey && (active === first || active === box)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  });
  $('#v3-palette').addEventListener('click', (e) => { if (e.target.id === 'v3-palette') closePalette(); });
  $('#v3-palette').addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const focusables = [...$('#v3-palette').querySelectorAll('input:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0]; const last = focusables[focusables.length - 1]; const active = document.activeElement;
    if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  });
  $('#v3-palette-input').addEventListener('input', () => { state.paletteIndex = 0; renderPalette(); });
  $('#v3-palette-input').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closePalette(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); const n = state.paletteVisible.length; if (!n) return;
      state.paletteIndex = (state.paletteIndex + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      $$('.palette-item').forEach((el, i) => el.classList.toggle('active', i === state.paletteIndex));
      $('#v3-palette-input').setAttribute('aria-activedescendant', `palette-opt-${state.paletteIndex}`);
    } else if (e.key === 'Enter') { e.preventDefault(); runPaletteIndex(state.paletteIndex); }
  });
  $('#v3-palette-list').addEventListener('click', (e) => { const b = e.target.closest('[data-palette-index]'); if (b) runPaletteIndex(Number(b.dataset.paletteIndex)); });
  document.addEventListener('keydown', (e) => {
    const meta = e.metaKey || e.ctrlKey;
    if (state.auth.locked) return;
    if (state.auth.menuOpen) {
      if (e.key === 'Escape') { e.preventDefault(); closeAccountMenu({ restoreFocus: true }); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') { e.preventDefault(); moveAccountMenuFocus(e.key); return; }
      if (e.key === 'Tab') closeAccountMenu();
    }
    if (meta && (e.key === ',' || e.code === 'Comma')) { e.preventDefault(); if (!$('#v3-modal').hidden) closeModal(); openAccountSettings(); return; }
    if (e.key === 'Escape') {
      if (!$('#v3-palette').hidden) { closePalette(); return; }
      if (!$('#v3-modal').hidden) { closeModal(); return; }
      if ($('#v3-app').classList.contains('sidebar-open')) { closeSidebar(); return; }
      if (toolsPickerUi && toolsPickerUi.open === true && typeof toolsPickerReducer === 'function') {
        toolsPickerUi = toolsPickerReducer(toolsPickerUi, { type: 'tools.close' });
        renderToolsPickerHost();
        const trigger = $('#shall-pd-tools-trigger'); if (trigger) trigger.focus?.();
        e.preventDefault();
        return;
      }
      if (state.view === 'settings' && updatesController && updatesController.handleKey(e.key)) { e.preventDefault(); return; }
    }
    if (state.auth.blocked) return;
    if (meta && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!$('#v3-palette').hidden) closePalette(); else if ($('#v3-modal').hidden) openPalette(); return; }
    if (meta && e.key.toLowerCase() === 'b') { e.preventDefault(); $('#v3-collapse').click(); return; }
    if (meta && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); return; }
    if (meta && e.altKey && ['1', '2', '3'].includes(e.key)) {
      e.preventDefault(); changeMode(e.key === '1' ? 'simple' : e.key === '2' ? 'professional' : 'command'); return;
    }
    if (e.metaKey && e.key === 'Enter') { e.preventDefault(); sendPrompt(); }
  });
  if (!sidebarModelAvailable() && localStorage.getItem('shall.v3.collapsed') === '1' && innerWidth > 980) $('#v3-app').classList.add('collapsed');
}
function togglePanel() {
  const panel = $('#v3-panel'); panel.hidden = !panel.hidden;
  if (!panel.hidden) renderContextPanel();
}
function renderContextPanel() {
  const p = state.progress.find((x) => x.id === state.messages.at(-1)?.id) || state.progress[0];
  $('#v3-panel-body').innerHTML = `<div class="panel-card"><h3>Current workspace</h3><div class="muted small">${esc(state.projects.find((x) => x.id === state.projectId)?.name || 'All projects')} · ${state.messages.length} messages in this chat</div></div>
    ${state.messages.at(-1) ? `<div class="panel-card"><h3>Latest prompt</h3><div class="small">${esc(state.messages.at(-1).title || state.messages.at(-1).prompt_text.slice(0, 120))}</div><div style="margin-top:7px;">${rawBadge(state.messages.at(-1).status)}</div></div>` : ''}
    ${p ? `<div class="panel-card"><h3>${esc(p.title)}</h3><div class="row">${statusBadge(p.ownerCategory, p.status)}<span class="muted small">${p.measuring ? p.percent + '% verified' : 'Assessing scope'}</span></div><div class="progress-bar" role="progressbar" aria-label="Verified completion" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p.percent ?? 0}" style="margin-top:8px;"><i style="width:${p.measuredPercent ?? p.percent ?? 0}%"></i></div><button class="btn small" style="margin-top:9px;" data-open-progress="${esc(p.id)}">Open progress</button></div>` : '<div class="panel-card muted small">No prompt selected yet.</div>'}
    <div class="panel-card"><h3>How progress works</h3><div class="muted small">Only verified acceptance criteria earn completion credit. A response, a plan or an opened PR alone never advances the percentage.</div></div>`;
}
function openConversationMenuForPrompt(id) {
  const m = state.messages.find((x) => x.id === id); if (!m) return;
  const goals = goalsForMessage(m);
  const goalRows = goals.map((g) => `<div class="row prompt-detail-goal-row">${goalBadgeHtml(g)}<strong>${esc(g.title)}</strong><span class="muted small">${esc(goalPercentText(g.progress))}</span><button type="button" class="btn small ghost" data-goal-open="${esc(g.id)}">Open goal</button><button type="button" class="btn small ghost" data-goal-detach-prompt="${esc(g.id)}" data-prompt-id="${esc(id)}">Detach</button></div>`).join('') || '<div class="muted small">No Goal is attached to this prompt.</div>';
  openModal(`<h2 id="v3-modal-title">${esc(m.title || m.prompt_text.slice(0, 90))}</h2><p>${esc(fmtTime(m.created_at))} · ${esc(m.status)}</p>
    <div class="prompt-detail-goals" role="group" aria-label="Prompt goal"><strong>Goal</strong>${goalRows}
      <div class="row" style="margin-top:7px;"><button type="button" class="btn small" data-goal-pick="prompt" data-prompt-id="${esc(id)}">${goals.length ? 'Set another Goal…' : 'Set a Goal for this prompt…'}</button></div>
    </div>
    <div class="form-actions" style="justify-content:flex-start;flex-wrap:wrap;"><button class="btn" id="msg-progress">Progress &amp; evidence</button><button class="btn" id="msg-copy">Copy prompt</button><button class="btn ghost" id="msg-close">Close</button></div>`);
  $('#msg-close').onclick = closeModal;
  $('#msg-progress').onclick = () => { closeModal(); state.progressExpanded.add(id); saveExpanded(); setView('progress').then(() => loadProgressDetail(id, { silent: true })); };
  $('#msg-copy').onclick = () => { navigator.clipboard?.writeText(m.prompt_text).then(() => toast('Prompt copied.')).catch(() => toast('Clipboard unavailable.')); closeModal(); };
}

function updatePermissionUi() {
  const sel = $('#v3-permission'); const status = $('#v3-permission-status'); const revoke = $('#v3-permission-revoke');
  if (sel && state.permissionMode) sel.value = state.permissionMode;
  if (!status) return;
  if (state.permissionMode === 'full_admin' && state.permissionGrant) {
    status.textContent = `Full Admin Access · ${state.permissionGrant.scopeType.replace('_', ' ')} · expires ${fmtTime(state.permissionGrant.expiresAt)}`;
    if (revoke) revoke.hidden = false;
  } else if (state.permissionMode === 'manual') {
    status.textContent = 'Manual — read / plan / proposal only';
    if (revoke) revoke.hidden = true;
  } else {
    status.textContent = state.permissionGrant ? 'Auto — policy-bounded (grant still active)' : 'Auto — policy-bounded';
    if (revoke) revoke.hidden = !state.permissionGrant;
  }
}
async function refreshPermissionState() {
  const sel = $('#v3-permission'); if (!sel) return;
  const saved = localStorage.getItem('shall.v3.permission') || 'auto';
  let grants = [];
  if (state.projectId) { try { const data = await api(`/api/v1/permissions/status?projectId=${encodeURIComponent(state.projectId)}`); grants = data.activeGrants || []; } catch { grants = []; } }
  state.permissionGrant = grants.find((g) => g.mode === 'full_admin') || null;
  const mode = saved === 'manual' ? 'manual' : (saved === 'full_admin' && state.permissionGrant ? 'full_admin' : 'auto');
  state.permissionMode = mode; sel.value = mode;
  if (saved === 'full_admin' && !state.permissionGrant) localStorage.setItem('shall.v3.permission', 'auto');
  updatePermissionUi();
}
function openFullAdminModal(onCancel) {
  const project = state.projects.find((p) => p.id === state.projectId);
  if (!state.projectId || !project) { toast('Choose an explicit project before enabling Full Admin Access.'); if (onCancel) onCancel(); return; }
  openModal(`<h2 id="v3-modal-title">Full Admin Access — confirm scope</h2>
    <p>Grant state-changing agent operations inside one project for a limited time. Spend limits, provider policy and project isolation remain enforced.</p>
    <div class="card" style="margin:10px 0;box-shadow:none;"><strong>Authorized scope</strong><div class="small" style="margin-top:6px;">Project: <strong>${esc(project.name)}</strong></div><div class="muted small">Project files, repositories/worktrees, local tests and builds, and project-scoped agent tools under existing runtime policy.</div><div class="muted small" style="margin-top:6px;"><strong>Still protected:</strong> other projects, OS root/admin actions, production deployment, paid API/SaaS spend, new credentials and weakening safety gates.</div></div>
    <div class="form-row"><label for="v6-perm-duration">Authorization duration</label><select class="select" id="v6-perm-duration"><option value="session:3600">Current session — 1 hour</option><option value="conversation:3600">Current conversation — 1 hour</option><option value="task:900">Current task — 15 minutes</option><option value="window:1800">Specified window — 30 minutes</option><option value="project_policy:604800">Project policy — 7 days</option></select></div>
    <div class="muted small">You can revoke this grant from the composer or Settings at any time. Revocation is recorded in the permission audit.</div>
    <div class="form-actions"><button class="btn" id="v6-perm-cancel">Cancel</button><button class="btn primary" id="v6-perm-grant">Grant Full Admin Access</button></div>`);
  state.modalCleanup = () => { if (onCancel && state.permissionMode !== 'full_admin') onCancel(); };
  $('#v6-perm-cancel').onclick = () => closeModal();
  $('#v6-perm-grant').onclick = async () => {
    const [scopeType, ttl] = ($('#v6-perm-duration').value || 'session:3600').split(':');
    const button = $('#v6-perm-grant'); button.disabled = true;
    try {
      const grant = await post('/api/v1/permissions/grants', { projectId: state.projectId, mode: 'full_admin', scopeType, scopeId: state.conversationId || null, ttlSeconds: Number(ttl), metadata: { source: 'composer_permission_modal', projectName: project.name } });
      state.permissionGrant = grant; state.permissionMode = 'full_admin'; state.modalCleanup = null;
      localStorage.setItem('shall.v3.permission', 'full_admin'); closeModal(); updatePermissionUi(); toast('Full Admin Access granted inside this project scope.');
    } catch (error) { button.disabled = false; toast(error.message); }
  };
}
async function revokePermissionGrant() {
  if (!state.permissionGrant) return;
  try { const result = await post(`/api/v1/permissions/grants/${encodeURIComponent(state.permissionGrant.id)}/revoke`, { reason: 'owner revoked from composer' }); state.permissionGrant = null; state.permissionMode = 'auto'; localStorage.setItem('shall.v3.permission', 'auto'); updatePermissionUi(); toast(result.status === 'revoked' ? 'Full Admin Access revoked.' : 'Grant is no longer active.'); }
  catch (error) { toast(error.message); }
}
async function initComposerSelectors() {
  if (state.composerSelectorsBound) { await refreshModelOptions(); return; }
  state.composerSelectorsBound = true;
  const permission = $('#v3-permission');
  if (permission) {
    permission.addEventListener('change', async () => {
      const next = permission.value; const previous = state.permissionMode || 'auto';
      if (next === 'full_admin') {
        if (state.permissionGrant) { state.permissionMode = 'full_admin'; localStorage.setItem('shall.v3.permission', 'full_admin'); updatePermissionUi(); return; }
        openFullAdminModal(() => { permission.value = previous; state.permissionMode = previous; updatePermissionUi(); });
        return;
      }
      state.permissionMode = next; localStorage.setItem('shall.v3.permission', next); updatePermissionUi();
    });
    const revoke = $('#v3-permission-revoke'); if (revoke) revoke.addEventListener('click', revokePermissionGrant);
  }
  const model = $('#v3-model');
  if (model) {
    model.addEventListener('change', () => { if (model.value) localStorage.setItem('shall.v3.modelId', model.value); else localStorage.removeItem('shall.v3.modelId'); toast('Model preference saved for this browser.'); });
    await refreshModelOptions();
  }
}
async function refreshModelOptions() {
  const model = $('#v3-model'); if (!model) return;
  try {
    const data = await api('/api/v1/models'); const models = data.models || [];
    const local = models.filter((m) => m.source === 'ollama'); const other = models.filter((m) => m.source !== 'ollama');
    model.innerHTML = '<option value="">AUTO — Recommended automatic routing</option>' +
      (local.length ? `<optgroup label="Local models">${local.slice(0, 50).map((m) => `<option value="${esc(m.id)}">${esc(m.identifier)} · local</option>`).join('')}</optgroup>` : '') +
      (other.length ? `<optgroup label="Other configured models">${other.slice(0, 50).map((m) => `<option value="${esc(m.id)}">${esc(m.identifier)} · ${esc(m.source)}</option>`).join('')}</optgroup>` : '');
    const saved = localStorage.getItem('shall.v3.modelId') || '';
    if ([...model.options].some((o) => o.value === saved)) model.value = saved;
  } catch { /* catalog optional */ }
}

let pwaInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); pwaInstallPrompt = event; const card = $('#v3-pwa-install-card'); if (card) card.hidden = false; });
window.addEventListener('appinstalled', () => { pwaInstallPrompt = null; const card = $('#v3-pwa-install-card'); if (card) card.hidden = true; if ($('.v3-app')) toast('Shall installed as an app.'); });

async function bootAuthorizedWorkspace() {
  await initComposerSelectors();
  await loadRoles();
  const booted = await bootNavigation();
  if (!booted) { renderAttachChips(); return false; }
  await refreshPermissionState();
  await refreshBadges();
  renderAttachChips(); restoreDraft(); setupIdleLock();
  // Plugin explorer data powers the composer Tools picker and the Discover tab.
  // The loader records its own honest error and never blocks boot on failure.
  try { await loadPluginExplorer(); } catch { /* recorded in discoverData.*Error */ }
  syncToolsForRoute();
  // Active emergency stops + the honest unavailable state; fail-open boot,
  // fail-closed controls (the load records its own error and disables writes).
  try { await loadEmergencyStops({ includeResumed: false, silent: true }); } catch { /* emergency chrome is best effort */ }
  startEmergencyPolling();
  return true;
}
async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  ensureShellNavigation();
  ensureAccountUi();
  ensureEmergencyUi();
  ensureQueueUi();
  ensureComposerGoalButton();
  initTheme(); applyLocale(localStorage.getItem('shall.v3.locale') === 'ar' ? 'ar' : 'en', { persist: false, rerender: false }); syncQuickControls(); bindStatic(); initUiIntegrations();
  await resolveAccount();
  if (state.auth.locked) { renderLockScreen(); return; }
  if (state.auth.blocked) { renderAuthScreen(); return; }
  await bootAuthorizedWorkspace();
}
init().catch((error) => {
  const el = $('#v3-view');
  if (el) el.innerHTML = `<div class="empty"><h3>Shall could not start</h3><p>${esc(error.message)}</p><button class="btn" onclick="location.reload()">Reload</button></div>`;
});
