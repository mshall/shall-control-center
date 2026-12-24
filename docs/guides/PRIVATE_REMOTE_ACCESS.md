# Private Remote Access — V3.0

Access the same Vanthor workspace from a phone/tablet over a private network. **No public ports, no AWS, no paid relay and no paid domain are required.** The Mac remains the execution host.

## Architecture (implemented in this slice)

- The authoritative local runtime serves the API, scheduler, conversations, evidence and `/v3` premium shell.
- `apps/remote-relay` is an **authenticated reverse proxy only**. It no longer calls `createApp()`; it does not own another queue, scheduler, worker or conversation history. `SHALL_RUNTIME_URL` defaults to `http://127.0.0.1:3995`.
- Public relay routes are minimal: `/pair` (bootstrap HTML), `/api/v1/remote/pair` (one-time code exchange), legacy device enrollment, health and static PWA assets. Protected application content never loads before authentication.
- Browsers enroll a device with a short-lived one-time code and receive a random session token in an `HttpOnly; SameSite=Strict` cookie. Only a SHA-256 hash is stored (`remote_sessions`). Sessions expire after 30 days and are revoked with the device.
- Existing Node device agents continue to use fresh Ed25519 request signatures; signed requests keep the prior full capability. Both paths proxy to the same runtime.
- Transport-level profiles: `viewer` (read-only), `operator` (send prompts, manage backlogs/queue), `reviewer` (operator plus ordinary action approvals), `owner` (full control subject to runtime policies). Unknown mutating routes fail closed to owner.
- Revoking a device invalidates its signed requests and browser sessions immediately. The host UI also has **Revoke all remote sessions**.
- Browser cookie mutations with an `Origin` header must be same-host (CSRF guard). Runtime host/origin guards still run after the proxy because the relay rewrites the upstream origin to loopback.
- Offline/timeout: when the authoritative runtime is unreachable, authenticated relay requests return `502 {offline:true}`; the client must not claim execution started. Recovery happens when the runtime returns.

## Connectivity options (provider-independent)

Choose the path that is authorized and costs nothing additional for your situation:

1. **Local network (LAN):** bind the relay to this Mac's private LAN address while the phone is on trusted Wi-Fi. No port forwarding.
2. **Private mesh:** NetBird Free or Tailscale where your specific use qualifies under their current terms. Free plans may restrict commercial use — verify current terms before relying on one for commercial workloads.
3. **Owner-managed overlay:** compatible WireGuard/VPN infrastructure you already operate.
4. **Self-hosted optional:** existing authorized infrastructure; Vanthor does not provision billable resources.

The relay refuses public binds (`assertPrivateBind`): loopback, RFC1918 LAN and Tailscale CGNAT ranges are accepted.

## Pairing journey

1. On the Mac, start the runtime (`vanthor start --port 3995` — legacy invocation path: `node scripts/shall.mjs start --port 3995` — or `make start`) and start the relay:
   ```
   SHALL_BIND=<private-ip-or-tailnet-ip> SHALL_RUNTIME_PORT=3995 npm --workspace @shall/remote-relay start
   ```
   The relay reads the same local store as the runtime (`SHALL_DATA_DIR` or the platform app-support default; CLI-managed runs can use canonical `VANTHOR_DATA_DIR` with legacy `SHALL_DATA_DIR` fallback).
2. In the V3 workspace open **Remote Control** (`/v3#remote`), enter the relay address the phone can reach, choose a permission profile, and press **New pairing code**.
3. Scan the QR (short-lived `/pair?code=…` URL) or enter the 8-character code on the phone.
4. Confirm device name/profile. The code is single-use and expires after 15 minutes; the browser receives only the HttpOnly session cookie. There is no long-lived secret in the QR/URL.
5. The paired browser opens `/` → `/v3` in production, or the URL you navigate to; all API calls act on the same runtime and scheduler.

## Verified in automated tests

- Relay `/` without a cookie redirects to `/pair`; `/pair` is public; API without credentials is 401.
- Pairing succeeds with a single-use code; code reuse is refused; cookie is HttpOnly + SameSite=Strict.
- A prompt submitted through the relay creates exactly one `prompt_runs` row and is readable by the desktop runtime.
- Viewer can GET but cannot POST prompts (403). Revoking the device rejects subsequent session requests (401).
- Runtime unreachable → 502 offline; runtime restored → 200 again.
- Legacy Ed25519 request verification (valid/wrong key/revoked/stale/tampered) remains covered.

## Not yet verified / limitations

- No physical-phone or genuinely separate-network test is claimed; localhost and in-process proxy tests only.
- NetBird/Tailscale installation, account login and eligibility checks are owner steps. No external network provider is configured automatically.
- No passkey/biometric reauthentication, push notifications, rate limiting or unattended relay service supervisor yet.
- The host Mac must be powered on and connected to execute local work. Offline browsers may keep a draft; a fully durable offline command outbox with revalidation is not implemented yet.
- The pairing page and relay cookie work over private HTTP (e.g., tailnet); for stronger transport security terminate TLS on your authorized private network path.
