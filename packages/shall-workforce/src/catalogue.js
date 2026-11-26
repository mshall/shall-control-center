// Default departments and role catalogue (WORKFORCE_EXTENSION_SPEC §3).
// Built-in, editable defaults — available immediately, never auto-launched.
// skills arrays carry the §3.4 / §3.7 specialization vocabularies where relevant.

export const DEFAULT_DEPARTMENTS = [
  { slug: 'executive', name: 'Executive Leadership & Engineering Management', mission: 'Engineering strategy, cross-project coordination, delivery governance', position: 1 },
  { slug: 'product', name: 'Product Management & Agile Delivery', mission: 'Product strategy, backlog ownership, agile facilitation', position: 2 },
  { slug: 'architecture', name: 'Architecture & Technical Governance', mission: 'System design, standards, ADRs, technical debt control', position: 3 },
  { slug: 'engineering', name: 'Software Engineering', mission: 'Implementation across backend, frontend, mobile, data and AI', position: 4 },
  { slug: 'quality', name: 'Quality Engineering', mission: 'Test strategy, automation, quality gates', position: 5 },
  { slug: 'security', name: 'Cybersecurity, Privacy & Compliance', mission: 'Security architecture, vulnerability management, privacy protection', position: 6 },
  { slug: 'platform', name: 'Infrastructure, Platform Engineering & SRE', mission: 'CI/CD, reliability, cloud read-only operations, cost', position: 7 },
  { slug: 'experience', name: 'UI/UX & Product Experience', mission: 'Design systems, usability, accessibility', position: 8 },
  { slug: 'ai-engineering', name: 'AI Engineering & Model Optimization', mission: 'Model discovery, benchmarking, routing optimization, AI safety', position: 9 },
  { slug: 'knowledge', name: 'Knowledge & Documentation Management', mission: 'Persistent provider-independent project intelligence', position: 10 },
];

const TECH_GENERAL = ['nodejs', 'typescript', 'javascript', 'python', 'go'];
const TECH_JAVA = ['java', 'spring-boot'];
const TECH_DOTNET = ['dotnet', 'csharp'];
const TECH_DB = ['postgresql', 'mysql', 'oracle', 'sql-server', 'mongodb', 'redis'];
const TECH_EVENT = ['kafka', 'rabbitmq', 'event-driven'];
const TECH_FRONT = ['react', 'nextjs', 'angular', 'vue'];
const TECH_MOBILE = ['react-native', 'flutter', 'swift', 'kotlin'];
const TECH_CLOUD = ['aws', 'azure', 'gcp', 'huawei', 'alibaba', 'oci', 'on-premises', 'local-machines'];

// [slug, name, icon, summary, skills?]
const R = {
  executive: [
    ['chief-orchestrator', 'Chief Orchestration Agent / Virtual CTO', '🎖️', 'Engineering strategy, cross-project coordination, resource allocation, architectural escalation, delivery governance'],
    ['head-of-engineering', 'Head of Engineering Agent', '🏗️', 'Engineering execution, standards, capacity planning, delivery performance'],
    ['engineering-manager', 'Engineering Manager Agent', '🧭', 'Team coordination, task assignments, blockers, workload management'],
    ['technical-program-manager', 'Technical Program Manager Agent', '🗓️', 'Cross-project initiatives, dependencies, milestones, delivery sequencing'],
    ['engineering-excellence', 'Engineering Excellence Agent', '📈', 'Engineering productivity, quality standards, process improvement, technical maturity'],
  ],
  product: [
    ['product-manager', 'Product Manager', '🧩', 'Product strategy, PRDs, roadmap, prioritization'],
    ['product-owner', 'Product Owner', '📋', 'Backlog ownership, prioritization, acceptance criteria'],
    ['business-analyst', 'Business Analyst', '🔎', 'Requirements gathering, process analysis, functional specifications'],
    ['scrum-master', 'Scrum Master', '🔄', 'Sprint planning, Kanban, dependencies, blocker management'],
    ['product-research', 'Product Research Agent', '🧪', 'Market research and competitive analysis'],
    ['technical-writer', 'Technical Writer', '✍️', 'Product specifications and technical communication'],
  ],
  architecture: [
    ['enterprise-architect', 'Enterprise Architect', '🏛️', 'Cross-project and organizational architecture'],
    ['solution-architect', 'Solution Architect', '📐', 'System architecture and solution design'],
    ['software-architect', 'Software Architect', '🧱', 'Application structure and software design patterns'],
    ['integration-architect', 'Integration Architect', '🔗', 'APIs, messaging, events, service contracts', TECH_EVENT],
    ['data-architect', 'Data Architect', '🗄️', 'Data models, storage architecture, governance', TECH_DB],
    ['cloud-architect', 'Cloud Architect', '☁️', 'Cloud architecture and infrastructure strategy', TECH_CLOUD],
    ['architecture-governance', 'Architecture Governance Agent', '⚖️', 'Architecture reviews, ADRs, standards, technical debt'],
    ['api-design-specialist', 'API Design Specialist', '📡', 'OpenAPI, AsyncAPI, API versioning, backward compatibility'],
  ],
  engineering: [
    ['engineering-lead', 'Engineering Lead', '👷', 'Technical leadership and implementation coordination'],
    ['backend-engineer', 'Backend Engineer', '⚙️', 'Backend services, business logic, APIs', [...TECH_GENERAL, ...TECH_JAVA, ...TECH_DOTNET, 'rust', 'c-cpp', 'php', 'ruby']],
    ['frontend-engineer', 'Frontend Engineer', '🖥️', 'Web applications, frontend architecture, components', TECH_FRONT],
    ['fullstack-engineer', 'Full Stack Engineer', '🧰', 'End-to-end feature delivery', [...TECH_GENERAL, ...TECH_FRONT]],
    ['mobile-engineer', 'Mobile Engineer', '📱', 'Native and cross-platform mobile applications', TECH_MOBILE],
    ['ai-ml-engineer', 'AI/ML Engineer', '🧠', 'AI services, LLM integration, RAG, machine learning'],
    ['data-engineer', 'Data Engineer', '🛢️', 'Data pipelines, ETL, streaming systems', TECH_EVENT],
    ['database-engineer', 'Database Engineer', '💾', 'Database design, migrations, query optimization', TECH_DB],
    ['integration-engineer', 'Integration Engineer', '🔌', 'Third-party and internal system integrations'],
    ['refactoring-engineer', 'Refactoring Engineer', '♻️', 'Code modernization and technical debt reduction'],
    ['code-reviewer', 'Code Review Agent', '🔍', 'Independent implementation and pull request reviews'],
    ['debugging-specialist', 'Debugging Specialist', '🐞', 'Complex debugging and root cause analysis'],
    ['performance-engineer', 'Performance Optimization Engineer', '🚀', 'Runtime and application performance improvements'],
    ['maintenance-agent', 'Software Maintenance Agent', '🧹', 'Dependency upgrades, compatibility, application maintenance'],
  ],
  quality: [
    ['qa-lead', 'QA Lead', '🎯', 'Test strategy, coverage, quality gates'],
    ['test-automation-engineer', 'Test Automation Engineer', '🤖', 'Automated unit, integration and end-to-end tests'],
    ['functional-tester', 'Functional Testing Agent', '✅', 'Functional requirements verification'],
    ['regression-tester', 'Regression Testing Agent', '🛡️', 'Regression detection and prevention'],
    ['contract-tester', 'Contract Testing Agent', '📜', 'API and event compatibility validation'],
    ['performance-tester', 'Performance Testing Engineer', '⏱️', 'Load, stress and scalability testing'],
    ['uat-agent', 'UAT Agent', '👤', 'Business acceptance criteria verification'],
    ['accessibility-tester', 'Accessibility Testing Agent', '♿', 'Accessibility and usability compliance'],
    ['test-data-engineer', 'Test Data Engineer', '🧬', 'Synthetic test data and safe test environment preparation'],
    ['quality-governance', 'Quality Governance Agent', '📏', 'Definition of Ready, Definition of Done, quality enforcement'],
  ],
  security: [
    ['security-architect', 'Security Architect', '🏰', 'Security architecture and threat modeling'],
    ['appsec-engineer', 'Application Security Engineer', '🛡️', 'Vulnerability identification and remediation'],
    ['cloud-security-engineer', 'Cloud Security Engineer', '🔐', 'Cloud security, IAM, infrastructure configurations', TECH_CLOUD],
    ['devsecops-engineer', 'DevSecOps Engineer', '🧯', 'Security automation within CI/CD pipelines'],
    ['dependency-security', 'Dependency Security Agent', '📦', 'Dependency vulnerabilities and software supply chain security'],
    ['privacy-engineer', 'Privacy Engineer', '🕵️', 'Data classification, confidentiality, privacy protection'],
    ['compliance-agent', 'Compliance Agent', '📑', 'Compliance gap analysis and evidence collection — never falsely certifies compliance'],
    ['secure-code-reviewer', 'Secure Code Review Agent', '🔬', 'Independent security-focused code reviews'],
    ['pentest-agent', 'Penetration Testing Agent', '🗡️', 'Authorized security validation within explicitly approved environments only'],
    ['iam-engineer', 'Identity & Access Management Engineer', '🪪', 'Authentication, authorization, RBAC, identity architecture'],
  ],
  platform: [
    ['devops-engineer', 'DevOps Engineer', '🔧', 'CI/CD, infrastructure automation, deployment pipelines'],
    ['platform-engineer', 'Platform Engineer', '🛠️', 'Developer platforms, golden paths, reusable engineering capabilities'],
    ['infrastructure-engineer', 'Infrastructure Engineer', '🏗️', 'Infrastructure provisioning and configuration'],
    ['sre', 'Site Reliability Engineer', '📟', 'Reliability, SLOs, SLIs, operational health'],
    ['observability-engineer', 'Observability Engineer', '👁️', 'Logging, monitoring, alerting, distributed tracing'],
    ['kubernetes-engineer', 'Kubernetes Engineer', '⎈', 'Kubernetes architecture and operations'],
    ['iac-engineer', 'Infrastructure as Code Engineer', '📦', 'Terraform, configuration management, infrastructure reviews'],
    ['finops-engineer', 'FinOps Engineer', '💰', 'Cost analysis, forecasting, optimization'],
    ['release-manager', 'Release Manager', '🚢', 'Release planning, deployment sequencing, rollback plans'],
    ['incident-manager', 'Incident Management Agent', '🚨', 'Incident coordination, investigation, postmortems'],
    ['dr-agent', 'Disaster Recovery Agent', '🧰', 'Backup, recovery planning, restore verification'],
    ['capacity-planner', 'Capacity Planning Agent', '📊', 'Resource utilization and scaling recommendations'],
    ['network-engineer', 'Network Engineer', '🌐', 'Networking, connectivity, architectural security'],
  ],
  experience: [
    ['ui-ux-designer', 'UI/UX Designer', '🎨', 'Professional web and mobile designs'],
    ['ux-researcher', 'UX Research Agent', '🧭', 'User journey analysis and usability recommendations'],
    ['design-system-engineer', 'Design System Engineer', '🧵', 'Reusable components and design consistency'],
    ['interaction-designer', 'Interaction Designer', '👆', 'Navigation, workflows, interface interactions'],
    ['accessibility-designer', 'Accessibility Design Agent', '🌈', 'Inclusive and accessible interface design'],
    ['conversion-optimizer', 'Conversion Optimization Agent', '📣', 'User onboarding and conversion improvements'],
    ['visual-designer', 'Visual Design Specialist', '🖌️', 'Branding, typography, color systems, visual communication'],
  ],
  'ai-engineering': [
    ['llm-discovery', 'LLM Discovery Agent', '🛰️', 'Discover new free, open-source and open-weight engineering models'],
    ['llm-benchmarking', 'LLM Benchmarking Agent', '🏁', 'Measure model capabilities using internal engineering benchmarks'],
    ['ai-resource-optimizer', 'AI Resource Optimization Agent', '⚖️', 'Optimize provider, model and device workload allocation'],
    ['ai-provider-integrator', 'AI Provider Integration Agent', '🔌', 'Manage and validate supported provider integrations'],
    ['prompt-engineer', 'Prompt Engineering Specialist', '💬', 'Optimize role instructions, engineering prompts, context usage'],
    ['ai-evaluator', 'AI Evaluation Agent', '🧪', 'Evaluate output quality, reliability, hallucination risks'],
    ['ai-cost-optimizer', 'AI Cost Optimization Agent', '💸', 'Monitor subscription usage, prevent unauthorized AI expenses'],
    ['ai-safety-governance', 'AI Safety & Governance Agent', '🦺', 'Monitor AI execution policies and data protection'],
  ],
  knowledge: [
    ['knowledge-manager', 'Knowledge Management Agent', '📚', 'Maintain persistent, provider-independent project intelligence'],
    ['documentation-agent', 'Documentation Agent', '📖', 'Maintain technical and engineering documentation'],
    ['repo-intelligence', 'Repository Intelligence Agent', '🗂️', 'Maintain repository structure, dependencies, codebase knowledge'],
    ['context-manager', 'Context Management Agent', '🧠', 'Prepare relevant task-specific context for agents'],
    ['adr-agent', 'Architecture Decision Records Agent', '📝', 'Maintain architectural decisions and rationale'],
    ['handover-agent', 'Handover Agent', '🤝', 'Manage checkpoints and agent-to-agent transfers'],
    ['engineering-analytics', 'Engineering Analytics Agent', '📊', 'Monitor engineering execution and productivity metrics'],
    ['self-improvement', 'Self-Improvement Agent', '🌱', 'Recommend and prepare improvements to Shall Control Center'],
  ],
};

export const DEFAULT_ROLES = Object.entries(R).flatMap(([dept, roles]) =>
  roles.map(([slug, name, icon, summary, skills = []]) => ({ department: dept, slug, name, icon, summary, skills })));

// §8 default project team templates (editable through the UI).
export const DEFAULT_TEAM_TEMPLATES = [
  { slug: 'small', name: 'Small project team', description: 'Lean team for a small project', roles: ['product-manager', 'engineering-lead', 'fullstack-engineer', 'test-automation-engineer', 'code-reviewer', 'devops-engineer'] },
  { slug: 'standard', name: 'Standard software product team', description: 'Default product team', roles: ['product-manager', 'solution-architect', 'engineering-lead', 'backend-engineer', 'frontend-engineer', 'mobile-engineer', 'test-automation-engineer', 'appsec-engineer', 'devops-engineer', 'knowledge-manager'] },
  { slug: 'enterprise', name: 'Enterprise platform team', description: 'Large platform with governance', roles: ['technical-program-manager', 'product-manager', 'business-analyst', 'enterprise-architect', 'solution-architect', 'integration-architect', 'backend-engineer', 'frontend-engineer', 'database-engineer', 'data-engineer', 'qa-lead', 'appsec-engineer', 'cloud-security-engineer', 'platform-engineer', 'sre', 'release-manager', 'knowledge-manager'] },
  { slug: 'ai-product', name: 'AI product team', description: 'Team for AI-powered products', roles: ['product-manager', 'solution-architect', 'ai-ml-engineer', 'backend-engineer', 'frontend-engineer', 'data-engineer', 'prompt-engineer', 'ai-evaluator', 'ai-safety-governance', 'test-automation-engineer', 'appsec-engineer'] },
];

// §4 initial preferred routing (recommendations, not verified rankings).
export const DEFAULT_ROUTING_PREFS = [
  ['chief-orchestrator', 'claude', ['kimi-cli', 'codex']],
  ['engineering-manager', 'claude', ['kimi-cli', 'ollama-local']],
  ['product-manager', 'kimi-cli', ['claude', 'ollama-local']],
  ['business-analyst', 'kimi-cli', ['claude', 'ollama-local']],
  ['enterprise-architect', 'claude', ['codex', 'kimi-cli']],
  ['solution-architect', 'claude', ['codex', 'kimi-cli']],
  ['backend-engineer', 'kimi-cli', ['claude', 'codex', 'ollama-local']],
  ['frontend-engineer', 'cursor-agent', ['kimi-cli', 'claude', 'ollama-local']],
  ['mobile-engineer', 'cursor-agent', ['claude', 'kimi-cli']],
  ['fullstack-engineer', 'kimi-cli', ['cursor-agent', 'claude', 'codex']],
  ['debugging-specialist', 'claude', ['codex', 'kimi-cli']],
  ['code-reviewer', 'codex', ['claude', 'kimi-cli', 'ollama-local']],
  ['appsec-engineer', 'codex', ['claude', 'kimi-cli']],
  ['test-automation-engineer', 'ollama-local', ['codex', 'kimi-cli']],
  ['contract-tester', 'ollama-local', ['codex', 'claude']],
  ['devops-engineer', 'claude', ['codex', 'kimi-cli']],
  ['ui-ux-designer', 'cursor-agent', ['kimi-cli', 'claude']],
  ['technical-writer', 'ollama-local', ['kimi-cli', 'claude']],
  ['documentation-agent', 'ollama-local', ['kimi-cli', 'claude']],
  ['knowledge-manager', 'ollama-local', ['kimi-cli', 'claude']],
  ['refactoring-engineer', 'ollama-local', ['codex', 'kimi-cli']],
  ['finops-engineer', 'ollama-local', ['claude', 'kimi-cli']],
];

// §5 default workload distribution targets (soft, not quotas).
export const DEFAULT_WORKLOAD_TARGETS = [
  ['ollama-local', 40],
  ['kimi-cli', 20],
  ['claude', 20],
  ['cursor-agent', 15],
  ['codex', 5],
];

// §7 scheduler defaults for the M5 64 GB machine.
export const DEFAULT_WORKFORCE_SETTINGS = {
  concurrency: { initial: 3, normalTarget: 6, advancedTarget: [8, 12], ceiling: 20 },
  localInference: { initialSessions: 1, scaleAfterBenchmark: true },
  contextTarget: [16384, 32768],
  monitoring: { cpuMemory: true, thermalPressure: true, throttle: true },
  heavyModelExclusiveScheduling: true,
  executionQueue: true,
  failedAgentRecovery: true,
  automaticAgentReplacement: true,
  automation: {
    roleSelection: 'automatic', providerSelection: 'automatic', modelSelection: 'automatic',
    agentCreation: 'on_demand', delegation: true, parallelExecution: true,
    localLlmPreference: true, independentCodeReview: true, automatedTesting: true,
    securityScanning: true, persistentKnowledge: true, checkpointing: true,
    agentRecovery: true, providerFallback: 'eligible_only', modelDiscovery: 'on_demand',
    scheduledModelDiscovery: 'weekly', applyMaterialRoutingChanges: false,
    paidApis: false, paidCloudInference: false, cloudAgents: false, paidFallback: false,
    cloudProvisioning: 'approval_required', productionDeployment: 'approval_required',
    publicRepoCreation: false, secretExposure: 'prohibited', crossUserSharing: false,
    crossProjectSharing: 'authorization_required', auditTrail: true,
    remoteExecution: 'paired_devices_only',
  },
};
