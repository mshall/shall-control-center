# Shall Control Center — AI Engineering Workforce, Organizational Structure and Intelligent Role Orchestration

## 1. Objective and instructions

Extend the existing Shall Control Center master specification and implementation to include a comprehensive, configurable AI Engineering Workforce Management and Organizational Orchestration capability.

Shall Control Center must operate as a complete AI-powered engineering organization, not merely as a dashboard for executing independent coding agents.

Before implementing:

- Read the existing Shall Control Center master specification.
- Review the current implementation, architecture, documentation and development backlog.
- Identify capabilities already implemented.
- Extend existing components rather than unnecessarily duplicating or replacing them.
- Update the master specification, architecture documentation, requirements register, development backlog and acceptance criteria.
- Preserve all previously agreed security, privacy, cost, remote execution, persistent knowledge and project isolation requirements.

This is an extension of Shall Control Center, not a separate application.

Do not inspect or modify my other business projects during implementation. They will be onboarded individually later through Shall Control Center.

Proceed autonomously with implementation, testing, documentation and authorized GitHub commits until the additional capabilities are completed.

---

# 2. Core workforce architecture

Implement a virtual engineering organization with the following hierarchy:

1. Human owner and executive leadership.
2. Chief Orchestration Agent.
3. Engineering management and technical program management.
4. Engineering departments.
5. Project-specific virtual teams.
6. Specialized AI agent roles.
7. Shared LLM and execution resource pool.

The human owner remains the ultimate decision-maker.

The Chief Orchestration Agent operates as a virtual CTO, coordinating engineering activities across all authorized projects and repositories.

However, the actual orchestration engine must remain provider-independent and enforce deterministic workflow, security, financial and approval policies.

No LLM should have unrestricted authority over the orchestration platform.

Clearly separate:

- Agent role: responsibilities, instructions, permissions and expected outcomes.
- Agent instance: a runtime execution session assigned to a task.
- LLM: the underlying intelligence used by an agent.
- Provider: the service or local inference engine providing the LLM.
- Execution device: the authorized machine executing the engineering workload.
- Project team: the logical collection of engineering roles assigned to a project.

A role must never be permanently coupled to a specific LLM provider.

---

# 3. Default engineering departments and agent role catalogue

Implement the following departments and roles as built-in, editable defaults.

These roles must be available immediately after installation, but they must not all launch simultaneously.

## 3.1 Executive leadership and engineering management

| Role | Primary responsibilities |
|---|---|
| Chief Orchestration Agent / Virtual CTO | Engineering strategy, cross-project coordination, resource allocation, architectural escalation and delivery governance |
| Head of Engineering Agent | Engineering execution, standards, capacity planning and delivery performance |
| Engineering Manager Agent | Team coordination, task assignments, blockers and workload management |
| Technical Program Manager Agent | Cross-project initiatives, dependencies, milestones and delivery sequencing |
| Engineering Excellence Agent | Engineering productivity, quality standards, process improvement and technical maturity |

## 3.2 Product management and Agile delivery

| Role | Primary responsibilities |
|---|---|
| Product Manager | Product strategy, PRDs, roadmap and prioritization |
| Product Owner | Backlog ownership, prioritization and acceptance criteria |
| Business Analyst | Requirements gathering, process analysis and functional specifications |
| Scrum Master | Sprint planning, Kanban, dependencies and blocker management |
| Product Research Agent | Market research and competitive analysis |
| Technical Writer | Product specifications and technical communication |

## 3.3 Architecture and technical governance

| Role | Primary responsibilities |
|---|---|
| Enterprise Architect | Cross-project and organizational architecture |
| Solution Architect | System architecture and solution design |
| Software Architect | Application structure and software design patterns |
| Integration Architect | APIs, messaging, events and service contracts |
| Data Architect | Data models, storage architecture and governance |
| Cloud Architect | Cloud architecture and infrastructure strategy |
| Architecture Governance Agent | Architecture reviews, ADRs, standards and technical debt |
| API Design Specialist | OpenAPI, AsyncAPI, API versioning and backward compatibility |

## 3.4 Software engineering

| Role | Primary responsibilities |
|---|---|
| Engineering Lead | Technical leadership and implementation coordination |
| Backend Engineer | Backend services, business logic and APIs |
| Frontend Engineer | Web applications, frontend architecture and components |
| Full Stack Engineer | End-to-end feature delivery |
| Mobile Engineer | Native and cross-platform mobile applications |
| AI/ML Engineer | AI services, LLM integration, RAG and machine learning |
| Data Engineer | Data pipelines, ETL and streaming systems |
| Database Engineer | Database design, migrations and query optimization |
| Integration Engineer | Third-party and internal system integrations |
| Refactoring Engineer | Code modernization and technical debt reduction |
| Code Review Agent | Independent implementation and pull request reviews |
| Debugging Specialist | Complex debugging and root cause analysis |
| Performance Optimization Engineer | Runtime and application performance improvements |
| Software Maintenance Agent | Dependency upgrades, compatibility and application maintenance |

Support technology-specific specializations, including:

- Java and Spring Boot.
- Node.js, JavaScript and TypeScript.
- NestJS, Express and Fastify.
- Python, Django and FastAPI.
- Go.
- .NET and C#.
- Rust.
- C and C++.
- PHP.
- Ruby.
- React and Next.js.
- Angular and Vue.
- React Native.
- Flutter.
- Swift and Kotlin.
- PostgreSQL, MySQL, Oracle and SQL Server.
- MongoDB and Redis.
- Kafka, RabbitMQ and event-driven architectures.

The list must be extensible through configuration.

## 3.5 Quality engineering

| Role | Primary responsibilities |
|---|---|
| QA Lead | Test strategy, coverage and quality gates |
| Test Automation Engineer | Automated unit, integration and end-to-end tests |
| Functional Testing Agent | Functional requirements verification |
| Regression Testing Agent | Regression detection and prevention |
| Contract Testing Agent | API and event compatibility validation |
| Performance Testing Engineer | Load, stress and scalability testing |
| UAT Agent | Business acceptance criteria verification |
| Accessibility Testing Agent | Accessibility and usability compliance |
| Test Data Engineer | Synthetic test data and safe test environment preparation |
| Quality Governance Agent | Definition of Ready, Definition of Done and quality enforcement |

## 3.6 Cybersecurity, privacy and compliance

| Role | Primary responsibilities |
|---|---|
| Security Architect | Security architecture and threat modeling |
| Application Security Engineer | Vulnerability identification and remediation |
| Cloud Security Engineer | Cloud security, IAM and infrastructure configurations |
| DevSecOps Engineer | Security automation within CI/CD pipelines |
| Dependency Security Agent | Dependency vulnerabilities and software supply chain security |
| Privacy Engineer | Data classification, confidentiality and privacy protection |
| Compliance Agent | Compliance gap analysis and evidence collection |
| Secure Code Review Agent | Independent security-focused code reviews |
| Penetration Testing Agent | Authorized security validation within explicitly approved environments |
| Identity and Access Management Engineer | Authentication, authorization, RBAC and identity architecture |

Security testing must remain restricted to authorized environments.

Compliance agents may assist with analysis and evidence collection but must never falsely certify regulatory compliance.

## 3.7 Infrastructure, platform engineering and SRE

| Role | Primary responsibilities |
|---|---|
| DevOps Engineer | CI/CD, infrastructure automation and deployment pipelines |
| Platform Engineer | Developer platforms, golden paths and reusable engineering capabilities |
| Infrastructure Engineer | Infrastructure provisioning and configuration |
| Site Reliability Engineer | Reliability, SLOs, SLIs and operational health |
| Observability Engineer | Logging, monitoring, alerting and distributed tracing |
| Kubernetes Engineer | Kubernetes architecture and operations |
| Infrastructure as Code Engineer | Terraform, configuration management and infrastructure reviews |
| FinOps Engineer | Cost analysis, forecasting and optimization |
| Release Manager | Release planning, deployment sequencing and rollback plans |
| Incident Management Agent | Incident coordination, investigation and postmortems |
| Disaster Recovery Agent | Backup, recovery planning and restore verification |
| Capacity Planning Agent | Resource utilization and scaling recommendations |
| Network Engineer | Networking, connectivity and architectural security |

Support specialization across:

- AWS.
- Microsoft Azure.
- Google Cloud Platform.
- Huawei Cloud.
- Alibaba Cloud.
- Oracle Cloud Infrastructure.
- On-premises infrastructure.
- Local development machines.

Cloud connections must be read-only by default. Connecting a cloud account must never automatically authorize infrastructure creation or paid services.

## 3.8 UI/UX and product experience

| Role | Primary responsibilities |
|---|---|
| UI/UX Designer | Professional web and mobile designs |
| UX Research Agent | User journey analysis and usability recommendations |
| Design System Engineer | Reusable components and design consistency |
| Interaction Designer | Navigation, workflows and interface interactions |
| Accessibility Design Agent | Inclusive and accessible interface design |
| Conversion Optimization Agent | User onboarding and conversion improvements |
| Visual Design Specialist | Branding, typography, color systems and visual communication |

## 3.9 AI engineering and model optimization

| Role | Primary responsibilities |
|---|---|
| LLM Discovery Agent | Discover new free, open-source and open-weight engineering models |
| LLM Benchmarking Agent | Measure model capabilities using internal engineering benchmarks |
| AI Resource Optimization Agent | Optimize provider, model and device workload allocation |
| AI Provider Integration Agent | Manage and validate supported provider integrations |
| Prompt Engineering Specialist | Optimize role instructions, engineering prompts and context usage |
| AI Evaluation Agent | Evaluate output quality, reliability and hallucination risks |
| AI Cost Optimization Agent | Monitor subscription usage and prevent unauthorized AI expenses |
| AI Safety and Governance Agent | Monitor AI execution policies and data protection |

## 3.10 Knowledge and documentation management

| Role | Primary responsibilities |
|---|---|
| Knowledge Management Agent | Maintain persistent, provider-independent project intelligence |
| Documentation Agent | Maintain technical and engineering documentation |
| Repository Intelligence Agent | Maintain repository structure, dependencies and codebase knowledge |
| Context Management Agent | Prepare relevant task-specific context for agents |
| Architectural Decision Records Agent | Maintain architectural decisions and rationale |
| Handover Agent | Manage checkpoints and agent-to-agent transfers |
| Engineering Analytics Agent | Monitor engineering execution and productivity metrics |
| Self-Improvement Agent | Recommend and prepare improvements to Shall Control Center |

All default roles must be editable, clonable, disableable and extensible through the UI.

---

# 4. Recommended default LLM provider configuration

I currently have:

- Kimi Code Pro.
- Claude Max.
- Cursor Pro+.
- ChatGPT Plus with applicable Codex access.
- A MacBook Pro M5 with 64 GB unified memory.
- Local LLM execution capabilities to be configured.

Use only officially supported and permitted integrations.

Verify the eligibility of each subscription for interactive, automated, unattended and remotely initiated execution. Do not assume that a subscription permits every execution method.

Implement the following initial preferred routing configuration:

| Engineering responsibility | Preferred candidate | Alternative candidates |
|---|---|---|
| Chief orchestration | Claude | Kimi, Codex |
| Engineering management | Claude | Kimi, Local |
| Product management | Kimi | Claude, Local |
| Business analysis | Kimi | Claude, Local |
| Enterprise architecture | Claude | Codex, Kimi |
| Solution architecture | Claude | Codex, Kimi |
| Backend engineering | Kimi | Claude, Codex, Qwen |
| Frontend engineering | Cursor | Kimi, Claude, Qwen |
| Mobile engineering | Cursor | Claude, Kimi |
| Full stack engineering | Kimi | Cursor, Claude, Codex |
| Complex debugging | Claude | Codex, Kimi |
| Independent code review | Codex | Claude, Kimi, Local |
| Security engineering | Codex | Claude, Kimi |
| Test automation | Local Qwen | Codex, Kimi |
| Contract testing | Local Qwen | Codex, Claude |
| DevOps and infrastructure | Claude | Codex, Kimi |
| UI/UX implementation | Cursor | Kimi, Claude |
| Technical documentation | Local LLM | Kimi, Claude |
| Knowledge management | Local LLM | Kimi, Claude |
| Refactoring | Local Qwen | Codex, Kimi |
| Model benchmarking | Local orchestration engine | All eligible providers |
| FinOps | Local LLM | Claude, Kimi |

These mappings are starting recommendations, not permanent assignments or verified comparative rankings.

The actual model selection must evolve according to internal benchmarks, real-world outcomes, privacy requirements, available resources and provider eligibility.

Use Auto model selection, Agent Mode and adaptive reasoning by default where officially supported.

Never force a premium model unnecessarily.

---

# 5. Default engineering workload allocation

Start with the following soft workload distribution targets:

| Provider pool | Initial allocation |
|---|---:|
| Local LLMs | 40% |
| Kimi Code | 20% |
| Claude Code | 20% |
| Cursor Agent | 15% |
| Codex | 5% |
| Total | 100% |

These allocations represent illustrative targets for eligible engineering workload, not token quotas or guaranteed capacity.

Make the allocation:

- Configurable globally.
- Configurable per project.
- Configurable per department.
- Configurable per role.
- Configurable per technology.
- Configurable per task complexity.
- Automatically adjustable when supported by measured performance.

Hard eligibility, quality, security and financial constraints must always take precedence over allocation preferences.

The optimization engine should gradually increase local LLM utilization whenever doing so maintains engineering quality and delivery reliability.

Do not prioritize cost reduction at the expense of critical engineering quality.

Do not allow separately billed API usage, paid inference or cloud agents as an automatic fallback.

---

# 6. Intelligent agent and model routing engine

For every task, evaluate the following before selecting an agent:

1. Required engineering role.
2. Project and repository.
3. Technology stack.
4. Task complexity.
5. Task risk level.
6. Required context length.
7. Agent benchmark performance.
8. Historical success rate.
9. Code review outcomes.
10. Rework rate.
11. Available subscription eligibility and known quotas.
12. Available machine resources.
13. Local memory consumption.
14. Estimated execution time.
15. Estimated incremental cost.
16. Data classification.
17. Privacy restrictions.
18. Tool requirements.
19. Task dependencies.
20. Independent reviewer availability.

First apply mandatory eligibility gates.

Reject candidates that lack the necessary permissions, privacy eligibility, tool capabilities, available resources or authorized financial scope.

For remaining eligible candidates, implement configurable routing scoring with these initial weights:

| Criterion | Default weight |
|---|---:|
| Engineering proficiency | 25% |
| Project and technology expertise | 15% |
| Historical task success | 15% |
| Context handling | 10% |
| Cost efficiency | 15% |
| Execution speed | 10% |
| Resource efficiency | 5% |
| Reliability | 5% |
| Total | 100% |

Show the selection rationale in the UI.

Treat unknown benchmark or quota data as unknown, not as invented values.

Support these operating modes:

- Automatic — default.
- Local Only.
- Maximum Quality.
- Fast Delivery.
- Cost Optimized.
- Balanced.
- Manual Agent Selection.
- Manual Provider Selection.
- Manual Model Selection.

All modes must respect mandatory security, privacy, financial and approval policies.

---

# 7. Default local execution and concurrency

Optimize for my MacBook Pro M5 with 64 GB unified memory.

Implement these recommended starting settings:

| Setting | Default |
|---|---|
| Initial concurrent agent sessions | 3 |
| Normal concurrency target | 6 |
| Advanced concurrency target | 8–12, only after validation |
| Configurable concurrency ceiling | 20 |
| Initial concurrent local inference sessions | 1 |
| Additional local inference sessions | Enabled after benchmarking |
| Initial context target | 16K–32K, depending on model |
| CPU and memory monitoring | Enabled |
| Thermal and memory pressure monitoring | Enabled |
| Automatic workload throttling | Enabled |
| Heavy-model exclusive scheduling | Enabled when necessary |
| Execution queue | Enabled |
| Failed agent recovery | Enabled |
| Automatic eligible-agent replacement | Enabled |

These are scheduling configurations, not guarantees of available hardware capacity.

The scheduler must dynamically account for inference, IDE processes, compilation, testing, databases, containers and other workloads.

Do not run an agent process merely because its logical role exists.

Use on-demand agent creation and execution.

Evaluate relevant engineering models through OpenCode, Ollama, Apple MLX or other verified local inference engines.

Include Qwen3-Coder-Next and Qwen3-Coder-30B-A3B as mandatory evaluation candidates, while verifying current availability, licenses, quantization options and practical hardware suitability.

Retain the previously specified local model discovery and benchmark requirements.

---

# 8. Project-specific virtual engineering teams

When onboarding a new project, automatically analyze its authorized repositories and available project context.

Recommend a virtual engineering organization based on:

- Product type.
- Business domain.
- Number of repositories.
- Technology stack.
- Existing architecture.
- Development maturity.
- Security risk.
- Operational requirements.
- Cloud infrastructure.
- Current backlog.
- Integration dependencies.
- Engineering capacity.

Provide the following default project team templates.

## Small project team

- Product Manager.
- Engineering Lead.
- Full Stack Engineer.
- QA Engineer.
- Independent Code Reviewer.
- Shared DevOps Engineer.

## Standard software product team

- Product Manager.
- Solution Architect.
- Engineering Lead.
- Backend Engineer.
- Frontend Engineer.
- Mobile Engineer, where applicable.
- QA Automation Engineer.
- Security Engineer.
- DevOps Engineer.
- Knowledge Management Agent.

## Enterprise platform team

- Technical Program Manager.
- Product Manager.
- Business Analyst.
- Enterprise Architect.
- Solution Architect.
- Integration Architect.
- Multiple Software Engineering roles.
- Database and Data Engineering roles.
- QA Lead.
- Security Engineering roles.
- Platform Engineering roles.
- SRE.
- Release Manager.
- Knowledge Management Agent.

## AI product team

- Product Manager.
- AI Solution Architect.
- AI/ML Engineer.
- Backend Engineer.
- Frontend Engineer.
- Data Engineer.
- Prompt Engineering Specialist.
- AI Evaluation Agent.
- AI Safety and Governance Agent.
- QA Engineer.
- Security Engineer.

These templates must be editable through the UI.

Roles may be shared across projects, but their runtime contexts, workspaces, credentials and permissions must remain isolated.

Shared LLM resources must not become shared unauthorized project memory.

---

# 9. Cross-agent communication and collaboration

Implement a structured communication and coordination layer between agents.

Agents must be capable of:

- Sending messages to other authorized agents.
- Requesting architecture clarification.
- Publishing interface contracts.
- Reporting blockers.
- Creating dependent tasks.
- Requesting independent reviews.
- Requesting assistance from specialist agents.
- Reporting security issues.
- Sharing authorized artifacts.
- Publishing test outcomes.
- Requesting task reassignment.
- Escalating decisions.
- Handing over unfinished work.

Use structured, durable events rather than relying exclusively on natural-language chat.

Support event types such as:

- TASK_CREATED
- TASK_ASSIGNED
- TASK_STARTED
- DEPENDENCY_DISCOVERED
- CONTRACT_PUBLISHED
- CONTRACT_UPDATED
- ARCHITECTURE_DECISION_CREATED
- IMPLEMENTATION_COMPLETED
- REVIEW_REQUESTED
- REVIEW_FAILED
- REVIEW_APPROVED
- SECURITY_ISSUE_FOUND
- TEST_FAILED
- TEST_PASSED
- AGENT_BLOCKED
- AGENT_UNAVAILABLE
- HANDOVER_CREATED
- TASK_REASSIGNED
- DEPLOYMENT_APPROVAL_REQUESTED
- DEPLOYMENT_COMPLETED
- POST_DEPLOYMENT_VERIFIED
- TASK_COMPLETED

Each event must include appropriate task, project, repository, actor, timestamp, correlation ID and artifact references.

Implement deduplication, authorization, event versioning, retries, delivery tracking and safe recovery.

Expose a human-readable conversation and activity timeline in the UI.

Do not create uncontrolled agent-to-agent discussion loops.

Implement configurable limits on delegation depth, message volume, retries and execution time.

---

# 10. Engineering execution lifecycle

Implement the following standard workflow:

1. User submits a prompt.
2. Orchestration engine identifies the scope.
3. Product Manager or Business Analyst produces requirements.
4. Architect defines the technical approach when required.
5. Engineering Manager decomposes the work.
6. Orchestrator constructs a dependency-aware execution plan.
7. Relevant agents are selected.
8. Independent tasks execute concurrently.
9. Dependent tasks wait for required artifacts and contracts.
10. Implementation agents produce code and test evidence.
11. Independent reviewers evaluate changes.
12. Security agents assess relevant risks.
13. QA agents execute applicable tests.
14. Failed checks generate corrective tasks.
15. Passing changes become eligible for release.
16. Release Manager prepares the deployment plan.
17. Human owner authorizes production deployment.
18. Authorized deployment executes.
19. SRE and QA perform post-deployment verification.
20. Knowledge agents update persistent project context.
21. Results are consolidated and presented to the user.

Use complexity-based workflows to avoid unnecessary overhead.

For example:

- A documentation correction should not require an entire architecture review.
- A database migration must receive appropriate database and operational review.
- A new authentication system must receive security, architecture and integration reviews.
- A production infrastructure change must receive deployment, cost and security validation.

Make workflow templates configurable.

---

# 11. Maker-checker governance

Implement engineering governance inspired by mature enterprise and banking engineering practices.

Enforce independent responsibilities for implementation, review, approval and production verification.

Default governance:

| Activity | Responsible role |
|---|---|
| Requirements | Product Manager / Business Analyst |
| Technical design | Architect |
| Implementation | Software Engineer |
| Code review | Independent Code Reviewer |
| Security review | Security Engineer |
| Functional verification | QA Engineer |
| Deployment preparation | Release Manager |
| Production authorization | Human owner |
| Post-deployment verification | SRE / QA |
| Knowledge update | Knowledge Management Agent |

An implementation agent must not independently approve its own work.

Where possible, select a different eligible model or provider for independent review.

Independence must be enforced using agent identity, execution context and access controls, rather than model naming alone.

For high-risk changes, require independently executed tests and human approval as appropriate.

These requirements cannot be bypassed by natural-language agent instructions.

Production authorization must be tied to the exact approved changes, environment and deployment plan.

---

# 12. Kanban integration

Integrate agent roles and responsibilities directly into the existing Kanban and task management system.

Retain the previously specified complete workflow, including:

- Backlog.
- Refinement.
- To Do.
- In Progress.
- Code Review.
- Security Review.
- Testing.
- UAT.
- Ready for Deployment.
- Deployment Approval.
- Deploying.
- Post-Deployment Verification.
- Done.

Support additional states:

- Blocked.
- Failed.
- Waiting for Dependency.
- Waiting for Agent.
- Waiting for Quota.
- Waiting for Device.
- Waiting for Resources.
- Waiting for Approval.
- Rolled Back.
- Cancelled.

Every task card should display:

- Assigned agent role.
- Actual executing LLM and provider.
- Assigned project and repository.
- Execution device.
- Parent task.
- Dependencies.
- Priority.
- Risk level.
- Current status.
- Execution time.
- Known or estimated cost.
- Linked pull requests.
- Code review status.
- Test results.
- Security review status.
- Approval requirements.
- Produced artifacts.
- Blockers and handover history.

Do not generate fake progress percentages.

Progress must be calculated from completed measurable steps or clearly labeled as an estimate.

---

# 13. Agent Workforce management UI

Create a dedicated Agent Workforce section in Shall Control Center.

## 13.1 Workforce overview

Display:

- Organizational hierarchy.
- Engineering departments.
- Available agent roles.
- Active agent instances.
- Assigned projects.
- Current tasks.
- Agent availability.
- Resource consumption.
- Provider distribution.
- Execution status.
- Performance metrics.
- Waiting and blocked agents.

Include grid, table, organizational chart and department views.

## 13.2 Agent role catalogue

Allow the user to:

- Create custom roles.
- Edit existing roles.
- Clone roles.
- Enable or disable roles.
- Archive roles.
- Configure names and icons.
- Configure role descriptions.
- Define responsibilities.
- Define required skills.
- Define role-specific prompts.
- Configure allowed providers and models.
- Configure fallback providers.
- Set permissions.
- Configure quality requirements.
- Configure review requirements.
- Configure escalation rules.
- Configure project eligibility.
- Configure maximum concurrency.
- Configure execution budgets.

Use rich-text editing for role instructions.

Version role definitions and prompts so previous configurations can be restored.

## 13.3 Agent details page

Display:

- Agent identity.
- Department.
- Role configuration.
- Current model and provider.
- Current assignment.
- Project and repository context.
- Execution device.
- Task history.
- Agent communications.
- Generated artifacts.
- Test results.
- Code changes.
- Historical quality scores.
- Resource consumption.
- Cost information.
- Failure and recovery history.

Provide authorized pause, resume, cancel, reassign and replace actions.

## 13.4 Organization designer

Create a visual organizational chart editor.

Allow the user to:

- Create departments.
- Define reporting hierarchies.
- Drag and drop logical roles into departments.
- Create project teams.
- Assign shared engineering roles.
- Configure escalation paths.
- Create reusable organization templates.

Changes to organizational configuration must not require application redeployment.

## 13.5 LLM assignment matrix

Provide a configurable matrix displaying agent roles against eligible providers and models.

Allow users to define:

- Preferred provider.
- Alternative providers.
- Local-only restrictions.
- Automatic routing.
- Manual routing.
- Minimum benchmark thresholds.
- Cost limitations.
- Data classification restrictions.

Include a Restore Recommended Defaults action.

## 13.6 Workload distribution dashboard

Display workload by:

- Provider.
- Model.
- Department.
- Project.
- Repository.
- Agent role.
- Execution device.
- Technology.
- Task complexity.

Show current actual allocation, configured targets and recommended changes.

## 13.7 Agent collaboration center

Provide:

- Agent communication timelines.
- Cross-project dependency graphs.
- Task handoff timelines.
- Architecture decision history.
- Collaboration status.
- Blockers.
- Escalations.
- Review requests.
- Dependency resolution status.

Make the entire experience responsive and usable from mobile devices.

---

# 14. Model discovery and workforce optimization

Retain and enhance the existing model discovery capabilities.

Provide the following UI actions:

- Discover Latest Engineering LLMs.
- Benchmark Available Models.
- Discover, Benchmark & Optimize.
- Recommend Agent Role Assignments.
- Optimize Engineering Workforce.
- Compare Current and Recommended Configuration.
- Apply Recommended Configuration.
- Restore Previous Configuration.

When discovering new models:

1. Verify availability from authoritative sources.
2. Verify license and usage eligibility.
3. Verify privacy and inference requirements.
4. Estimate hardware requirements.
5. Evaluate engineering-specific capabilities.
6. Run approved internal benchmarks.
7. Compare against existing models.
8. Recommend suitable engineering roles.
9. Recommend updated workload allocation.
10. Explain expected advantages and limitations.
11. Obtain authorization before material configuration changes requiring approval.
12. Monitor real-world performance after activation.

The model benchmark system must include Node.js and TypeScript as first-class engineering technologies, in addition to the previously specified technology stack.

Do not fabricate benchmark scores, estimated savings or model capabilities.

Model recommendations must distinguish public evidence, locally measured results and actual engineering performance.

---

# 15. Agent recovery, replacement and persistent knowledge

Every active agent must create durable checkpoints throughout task execution.

Checkpoints should contain:

- Project and repository identifiers.
- Git branch.
- Current Git revision.
- Relevant code changes or patch references.
- Assigned role.
- Task objective.
- Acceptance criteria.
- Completed work.
- Remaining work.
- Relevant architectural decisions.
- Dependencies.
- Known issues.
- Test results.
- Relevant artifacts.
- Recommended next actions.

Exclude credentials, secrets and hidden model reasoning.

If an agent:

- Reaches its subscription limit.
- Becomes unavailable.
- Crashes.
- Encounters a provider outage.
- Runs out of memory.
- Is manually replaced.
- Is interrupted by device failure.

Then the orchestrator must:

1. Preserve the latest available checkpoint.
2. Safely stop or quarantine the previous execution.
3. Determine whether side effects have already occurred.
4. Evaluate alternative eligible agents.
5. Select a replacement or queue the task.
6. Load the task and project context.
7. Verify the current code state.
8. Resume from the last reliable checkpoint.
9. Prevent duplicate operations.
10. Record the complete handover history.

Implement durable task state, leases and fencing mechanisms to prevent competing agents from executing the same exclusive operation.

Recovery from machine loss must be supported through tested, authorized off-device backups of essential engineering context and task checkpoints.

---

# 16. Engineering performance management

Implement measurable engineering metrics at organization, project, department, role, provider and model levels.

Include:

- Task completion rate.
- Task success rate.
- First-pass acceptance rate.
- Code review rejection rate.
- Rework rate.
- Defect escape rate.
- Test pass rate.
- Regression rate.
- Security findings.
- Average execution duration.
- Engineering throughput.
- Lead time for changes.
- Cycle time.
- Deployment frequency.
- Change failure rate.
- Failed deployment recovery time.
- Blocked task duration.
- Agent availability.
- Agent recovery success.
- Provider utilization.
- Local LLM utilization.
- Known token consumption.
- Known incremental cost.
- Memory and CPU consumption.
- Context retrieval effectiveness.

Clearly document metric definitions and data sources.

Distinguish actual measurements from estimates and unavailable data.

Do not rank agents solely by speed, number of tasks completed or volume of code produced.

Prioritize correctness, maintainability, security, reliability and business acceptance.

---

# 17. Default automation and security settings

Configure the following recommended defaults:

| Capability | Default |
|---|---|
| Agent role selection | Automatic |
| Provider selection | Automatic |
| Model selection | Automatic where supported |
| Agent execution mode | Enabled where supported |
| Reasoning effort | Adaptive where supported |
| Project team recommendation | Enabled |
| Agent creation | On demand |
| Agent delegation | Enabled within policy |
| Parallel task execution | Enabled |
| Local LLM preference | Enabled |
| Subscription optimization | Enabled |
| Independent code review | Enabled |
| Automated testing | Enabled |
| Security scanning | Enabled |
| Persistent knowledge | Enabled |
| Agent checkpointing | Enabled |
| Agent recovery | Enabled |
| Provider fallback | Enabled for eligible authorized providers |
| Model discovery | Enabled on demand |
| Scheduled model discovery | Weekly by default, configurable |
| Automatic model benchmarking | Within approved resource limits |
| Workload optimization recommendations | Enabled |
| Automatic application of material routing changes | Disabled by default |
| Separately billed AI APIs | Disabled |
| Paid cloud AI inference | Disabled |
| Cloud-hosted engineering agents | Disabled |
| Automatic paid fallback | Disabled |
| Cloud infrastructure provisioning | Approval required |
| Production deployment | Approval required |
| Public repository creation | Disabled |
| Unrestricted agent access | Disabled |
| Secret exposure to LLMs | Prohibited |
| Cross-user context sharing | Disabled |
| Cross-project context sharing | Explicit authorization required |
| Engineering audit trail | Enabled |
| Remote device execution | Authorized paired devices only |

The default financial objective remains zero incremental AI expenditure beyond existing subscriptions and authorized local hardware resources.

AWS and other cloud usage must remain subject to account-specific pricing, free allowances and cost protection.

Never interpret a provider connection as financial authorization.

---

# 18. Remote execution and multi-user considerations

Integrate the workforce management capability with the existing Shall Device Agent architecture.

Each user must have independently isolated:

- Projects.
- Repositories.
- Connected devices.
- Provider configurations.
- Subscription credentials.
- Agent roles.
- Engineering teams.
- Task history.
- Persistent context.
- Approval policies.

Allow the user to submit prompts and monitor the complete workforce remotely from mobile.

The orchestration system must select an authorized execution device based on availability, permissions and available resources.

AWS or another configured remote control plane should remain responsible only for approved lightweight coordination capabilities by default.

Do not move actual engineering workloads to paid cloud compute or cloud inference without explicit authorization.

When the execution device is offline, queue the task safely and resume when the device becomes available.

---

# 19. Self-improvement capabilities

Allow Shall Control Center to recommend improvements to its own:

- Agent catalogue.
- Organizational templates.
- Role instructions.
- Routing policies.
- Scheduling algorithms.
- Security controls.
- User experience.
- Model integrations.
- Engineering benchmarks.
- Context management.
- Recovery mechanisms.
- Infrastructure.
- Cost optimization.

Self-development must occur in isolated workspaces or Git branches.

Changes must receive independent review, automated testing and applicable approval before replacing the active system.

The platform must never silently rewrite its own security, permission or financial controls.

---

# 20. Implementation and acceptance requirements

Do not consider this feature complete until the following are implemented and verified:

1. A configurable catalogue containing all default engineering roles.
2. A configurable organizational structure with engineering departments.
3. Project-specific team templates.
4. Dynamic agent creation and assignment.
5. Role-independent LLM provider architecture.
6. Intelligent routing with mandatory eligibility gates.
7. Provider and model preference configuration.
8. Dependency-aware task execution.
9. Structured cross-agent communication.
10. Independent code review and maker-checker governance.
11. Kanban integration.
12. Agent Workforce UI.
13. Organizational Chart UI.
14. LLM Assignment Matrix UI.
15. Workload Distribution Dashboard.
16. Agent Collaboration Center.
17. Agent performance metrics.
18. Persistent role and project context.
19. Agent checkpoint and recovery mechanisms.
20. Model discovery and workforce optimization.
21. Mobile-compatible workforce management.
22. Strict user and project isolation.
23. Financial and security policy enforcement.
24. Unit, integration and end-to-end tests.
25. Documentation covering configuration, architecture and operation.
26. A tested demonstration using synthetic projects and repositories.

The demonstration must show at least:

- One engineering request decomposed into multiple roles.
- At least two eligible agent instances collaborating on dependent tasks.
- Parallel execution on independent tasks.
- Actual code changes in authorized synthetic repositories.
- Independent implementation review.
- Automated testing.
- Kanban transitions based on real evidence.
- Agent failure or simulated quota exhaustion.
- Replacement-agent recovery from a checkpoint.
- Consolidated engineering results in the UI.
- An attempted unauthorized paid API fallback being blocked.
- An attempted unauthorized production deployment being blocked.

Where a provider integration cannot be verified due to account, licensing, technical or permission constraints, explicitly report it as unverified or blocked.

Never represent simulated integrations as successfully verified production integrations.

---

# 21. GitHub and documentation requirements

Implement these enhancements within the existing standalone Shall Control Center GitHub repository.

Update the relevant documentation, including:

- README.md
- AGENTS.md
- MASTER_SPECIFICATION.md
- REQUIREMENTS_REGISTER.md
- Architecture documentation.
- Agent role catalogue.
- Organization templates.
- LLM routing documentation.
- Provider compatibility matrix.
- Workforce management guide.
- Agent collaboration protocol.
- Quality governance documentation.
- Security documentation.
- Project onboarding documentation.
- Model benchmark documentation.
- Recovery and disaster recovery documentation.
- Testing documentation.
- Development roadmap.
- Implementation progress and outstanding limitations.

Create or update architecture decision records explaining significant engineering decisions.

Commit and push authorized changes to the private Shall Control Center repository.

Do not modify unrelated repositories.

---

# 22. Final execution instructions

You are responsible for implementing this entire extension autonomously as part of Shall Control Center.

Do not stop after producing a proposed architecture, mockup or implementation plan.

Proceed through:

1. Existing implementation assessment.
2. Requirements reconciliation.
3. Architecture design.
4. Database and domain model changes.
5. Backend development.
6. Orchestration engine development.
7. Agent communication implementation.
8. Frontend and mobile-responsive UI development.
9. Provider integration validation.
10. Security and governance implementation.
11. Automated testing.
12. Synthetic end-to-end demonstrations.
13. Documentation.
14. GitHub commits and authorized pushes.
15. Final verification.

Maintain persistent implementation checkpoints throughout the work so any other authorized coding agent can continue development if you become unavailable.

Only ask me to intervene when genuinely required for authentication, permissions, explicit financial authorization, security-sensitive decisions or unavoidable external blockers.

At completion, provide a consolidated engineering report containing:

- Implemented capabilities.
- Available engineering roles and departments.
- Default organization configuration.
- Supported and verified LLM providers.
- Current routing configuration.
- Recommended workload distribution.
- Screenshots of the implemented UI.
- Test results and supporting evidence.
- Security verification results.
- Known limitations.
- GitHub repository and relevant commits.
- Local and remote access instructions.
- Any outstanding actions that genuinely require my involvement.

The final objective is a production-quality, provider-independent, configurable AI Engineering Organization operating through Shall Control Center, capable of supporting multiple existing and future software projects while optimizing engineering quality, delivery speed, privacy and cost.

Begin implementation now.