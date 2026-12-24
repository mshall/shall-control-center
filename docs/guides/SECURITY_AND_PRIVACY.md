# Vanthor security and privacy — current controls

> **Naming:** Vanthor is the product name (Arabic **فانثور**); the legacy name “Shall Control Center” is a compatibility alias only. The security identifiers below — including `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `x-shall-token` / `X-Shall-Api-Token` and `x-shall-runtime` — are unchanged, legacy-only and must not be renamed. The CLI's six configuration overrides use canonical `VANTHOR_*` names with legacy `SHALL_*` fallback (see [Operations CLI](OPERATIONS_CLI.md)); secret-bearing names and headers are never aliased. See [Vanthor identity and RTL usage](vanthor-identity.md).

## Implemented and verified

- **Loopback binding:** `server.js` defaults to `127.0.0.1`. A non-loopback bind refuses to start unless both `SHALL_ALLOW_REMOTE=1` and a strong `SHALL_API_TOKEN` are set.
- **Local API trust fence:** untrusted `Host` values and cross-origin/`Origin: null`/cross-site state-changing requests are refused; same-origin allowed. Optional bearer token (`Authorization: Bearer` or `X-Shall-Api-Token` using header `x-shall-token`) protects data APIs; health/readiness stay available.
- **Response headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: no-referrer`, restrictive permissions policy.
- **Explicit execution context:** tenant/org/workspace/project/repository/worktree/branch/session/conversation/agent/execution/initiator/permission profile/environment/policy are server-resolved, hashed, persisted in `execution_contexts` and attached to checkpoints. Active-project UI state is not an input to authorization.
- **Execution boundary:** repository `local_path` and registered worktree paths must exist and be directories; missing/unreadable fails closed. No cwd fallback. The running source checkout is refused unless execution targets a registered non-main worktree.
- **Local tool boundary:** relative tool paths only; realpath checks against authorized root; symlink escapes, path traversal, `.git`, credential/config names blocked; no shell; argv allowlist; output/iteration/time caps; child process groups terminated on abort.
- **Classification/policy gates:** existing guard/policy remain before dispatch; paid categories C–F disabled at $0; provider eligibility requires authenticated + verified unattended evidence.
- **Data minimization for agents:** discovery never reads provider credentials; DeepSeek handoff has an explicit scope warning and requires owner initiation/result import.
- **Data location:** live DB/WAL/attachments moved out of iCloud source to machine-local app-support. Legacy files left intact.
- **Secret scanning:** `npm run secret-scan` checks tracked + untracked (non-ignored) text files for private keys and token patterns; CI runs it. It is a current-tree supplement, not full history scanning.

## Known remaining risks / gaps

- This is a single-owner architecture: no full user login/session UI is enforced on all loopback reads/writes by default. Anyone/any process on the same macOS account that can reach loopback may call APIs unless `SHALL_API_TOKEN` is configured. Set a token for stronger local protection.
- Remote web UI usability with token auth and device enrollment/revocation are incomplete.
- Several legacy endpoints (knowledge, flow, outcomes, notifications, collab) still use active-project or owner-wide lookup rather than explicit project scope — see `REQUIREMENTS_TRACEABILITY.md` P0-009.
- No comprehensive dependency vulnerability, SBOM, secret-history or third-party license audit has completed. Public publication remains blocked.
- Do not commit `.env`, credentials, runtime DB/WAL, logs, private screenshots or personal paths. `.gitignore` covers common runtime/secret files.
