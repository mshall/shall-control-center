# Private Remote Access (Mode B) — spec §18/§33

Access Shall Control Center from your phone/tablet over a private encrypted network. **$0, no AWS, no public ports.**

## Architecture (implemented and verified)

- `apps/remote-relay` (`make remote-start`) — serves the full runtime API on a **private bind only**; public binds are refused at startup in code.
- Every request (except enrollment) requires a **fresh Ed25519 signature** from an enrolled, non-revoked device (5-minute replay window, body-hash integrity).
- Enrollment uses the one-time pairing code (8 chars, 15-min TTL) created in the shell. The device generates its own keypair — the private key never leaves the device.
- Ollama and other inference endpoints are never exposed (spec §33); the relay only proxies the control API.

## Verified 2026-11-26

- Public bind `0.0.0.0` → hard startup refusal.
- Unsigned request → 401; revoked device → 401; stale timestamp (>5 min) → 401; tampered body → 401.
- Enroll via relay with pairing code → signed access to `/api/v1/health|models|onboarding/status` → 200.

## Network layer: Tailscale Personal (verified eligible)

- Personal plan: **$0, up to 6 users, unlimited user devices**, non-commercial use (tailscale.com/pricing, verified 2026-11-26).
- WireGuard-based mesh, NAT traversal, no port forwarding, no router changes.
- Alternatives recorded: ZeroTier (free, 10 devices), NetBird/Headscale self-host (no seat cap).

## Setup (user steps — Tailscale's macOS app install requires your approval)

1. Install Tailscale on this Mac: https://tailscale.com/download/mac (App Store or standalone). Sign in (Apple/Google/GitHub/Microsoft SSO).
2. Install Tailscale on your phone and sign in to the same tailnet.
3. Get this Mac's tailnet IP: `tailscale ip -4` (a `100.x.y.z` address).
4. Start the relay on the tailnet address:
   ```
   SHALL_BIND=$(tailscale ip -4) make remote-start
   ```
5. In the shell on this Mac: create a pairing code (My Devices), then on the phone browse to `http://100.x.y.z:3100/` and enroll with the code.
6. Revoke any device at any time in the shell — its signatures stop working immediately.

## Fallback without Tailscale

LAN-only access: `SHALL_BIND=192.168.x.x make remote-start` while phone and Mac share the same trusted Wi-Fi. The same device-signature auth applies.
