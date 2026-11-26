# Vendor patch 0001 — CEZ_API_PORT honored by dev.mjs

- **File:** `vendor/cezar/scripts/dev.mjs`
- **Change:** `let apiPort = Number(process.env.CEZ_API_PORT ?? 4321);` (was hardcoded 4321)
- **Reason:** Shall Control Center runs the cockpit on port 5985 (owner port policy); env-based override keeps upstream defaults intact and is upstreamable.
- **Risk:** none when env unset (identical behavior).
