# V6 permissions and explicit model selection

**Scope:** chat/code/game shared composer → prompt API → execution context/worker.
This is an enforcement foundation, not a blanket sandbox guarantee.

## Mode mapping (server enforced)

| UI option | Backend meaning | State-changing prompt |
|---|---|---|
| **Auto** | Policy-bounded defaults; client-supplied escalation profiles are ignored | Allowed within existing runtime policy, project/repository gate and $0 paid fallback policy |
| **Manual** | Read/plan/proposal only (`read-only`, L1) | `execute` / `autonomous` creates a waiting prompt + reviewable action proposal; read/plan asks allowed |
| **Full Admin Access** | Explicit owner-issued grant (`owner-authorized`, L4) scoped to one project | Allowed only while grant is active, unexpired, unrevoked and belongs to user+project; rechecked before run, dispatch and local-coder model turns |

Spending authorization, provider policy, project isolation, classification and
production deployment gates are **not** disabled by Full Admin Access.

## Grant lifecycle

Migration `0048_v6_permissions` adds `permission_grants`, `permission_events`,
and prompt columns `permission_mode`, `permission_grant_id`,
`requested_model_id`.

- Create: `POST /api/v1/permissions/grants` with `projectId`, `scopeType`
  (`task|conversation|session|mission|window|project_policy`), optional
  `scopeId`, `ttlSeconds` 60…2,592,000 (30 days max) and metadata. Mode is
  forced to `full_admin`; owner identity comes from the authenticated runtime
  bootstrap, never the request body.
- Status: `GET /api/v1/permissions/status?projectId=…` returns mode metadata and
  active grants.
- Revoke: `POST /api/v1/permissions/grants/:id/revoke` and
  `POST /api/v1/permissions/revoke-all`.
- Audit: `GET /api/v1/permissions/audit?projectId=…` (`grant_created`,
  `grant_revoked`).
- Expired, revoked, missing, foreign-project, foreign-user or malformed grants
  fail closed with explicit `permission/*` errors.

The composer opens a concise confirmation modal showing the active project,
authorized work, protected boundaries and duration options. Active grant
status/expiry and a Revoke button are shown in the composer; Settings shows the
Permissions card and Revoke. Revocation is immediate for new submissions and
for subsequent model turns/checkpoints.

### Manual action proposals (CP-098)

Manual `execute`/`autonomous` prompts are staged as `waiting` with a pending
`permission_proposals` record and shown in Chat as **Awaiting manual approval**
and in Action Required with the exact requested action, mode, project and
expiry. **Approve once** changes the prompt to queued; the worker claims and
consumes the one-shot approval before any state change. **Reject** cancels the
prompt. The proposal is an action-scope review, not a code-diff preview; policy
gates/capacity can still block after approval, and no per-tool approval UI is
added inside an approved run. Auto prompts need no manual proposal.

### In-flight revocation (CP-103)

Full Admin runs register an AbortController with the active grant. Revoking the
grant (or revoke-all) aborts those controllers and returns `abortedRuns`; the
combined scheduler+permission signal is passed to chat models, provider CLI
dispatch and the local coding agent. Post-call/post-dispatch guards return
`blocked` with `permission/grant-revoked-in-flight`, record a step, and stop
further operations. Tested with an active model stub; a real provider CLI was
not run.

## Explicit model selection

The composer sends `modelId` from `/api/v1/models`. Only installed local Ollama
models with `active` or `qualified` lifecycle are accepted by the current
runtime. Explicit choice sets `requested_model_id`, binds a local capacity with
`explicit: true`, and is honored for conversational/execution routing without
silent substitution. Missing/unsupported/external choices return 400
`model/not-found` or `model/unsupported` with a user-visible explanation.
AUTO remains the default recommended routing and preserves existing policy.

### Invocation and fallback (CP-099)

`runPromptRun` invokes the bound local model identifier through the configured
chat-model call. **AUTO** tries eligible local Ollama models in score/identifier
order and falls back locally after an attempt failure/empty response; it never
uses discovered external models and never calls a paid provider. **Explicit**
selection invokes only that model and, on failure, returns a clear failed state
with *Automatic fallback is disabled for explicit model selection*; it never
silently substitutes another model. All-fail AUTO returns waiting with the last
error. Tests use `codingModelCall` stubs because no local Ollama model is
installed on this machine; real Ollama transport remains to be exercised.

## Verification and limits

See CP-095, `TEST_EVIDENCE.md`, `permissions.test.js`, `v6-permissions.test.js`,
`reports/evidence/v6-permissions-qa-2026-12-21.json` and
`reports/screenshots/v6-permissions-*.png`.

Not yet implemented: AI-authored code-diff proposal preview before approval;
per-tool approval inside an approved run; actual full-admin code-editing run
against an installed local model; real provider-CLI revocation was not run
(the signal and post-dispatch guard are wired). No paid fallback/spend was enabled.
