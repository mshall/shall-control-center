# V6 monetization sandbox and remote game review

## Monetization sandbox (CP-102)

Local-only virtual economy inside Game Studio. **No real payments, live ads,
store submission, payment SDK or external provider.** Every new game defaults:
sandbox off, real payments off, ads off, balance 0 sparks.

- Migration `0052_v6_game_monetization`: policy, virtual wallet, ledger
  (`earn`/`spend`), sandbox cosmetic entitlements.
- Products: `Twilight Frame` (6 sparks), `Lantern Trail` (4 sparks) — cosmetic
  preview entitlements, not real purchases.
- `POST /api/v1/game-studio/games/:id/monetization/policy` accepts
  `sandboxEnabled`; any `realPaymentsEnabled` or `adsEnabled: true` is rejected
  400 and DB constraints keep those flags at 0.
- `POST .../monetization/earn` validates 1…1000 sparks and requires sandbox
  enabled; `POST .../monetization/purchase` requires enabled, valid product,
  sufficient balance and grants one entitlement; duplicate purchase returns
  `alreadyOwned` without charging; ledger records both earn/spend.
- `GET .../monetization` returns policy/products/wallet/entitlements/ledger and
  the explicit boundary. UI **Monetization sandbox** modal offers enable/disable,
  earn 3 virtual sparks, buy with virtual sparks and ledger.

Evidence: browser QA enabled sandbox, earned 3+3, bought Twilight Frame for 6,
balance 0, ledger [spend 6, earn 3, earn 3], entitlement owned, real-payment
attempt 400, zero console errors. `reports/evidence/v6-monetization-qa-2026-12-21.json`,
`reports/screenshots/v6-monetization-sandbox.png`; service test covers defaults,
fail-closed real payments/ads, insufficient credits, duplicate purchase.

**Limits:** test currency only; entitlements are not yet applied to the
playable reference game or a store; no revenue reporting, refunds, taxes,
localization/currency compliance, ads or store integration.

## Remote game review

Authenticated remote control sessions (viewer or higher) can GET `/game/` and
`/game/game.js` through the relay; the relay proxies to the authoritative
runtime and marks `x-shall-runtime: authoritative-proxy`. Unauthenticated
`/game/` is rejected 401 (the game page is not in the public-asset allowlist).
Remote Control view includes an **Open Lantern Meadows** link. Regression test
`v3-remote-relay.test.js` covers authenticated game page/script and unauth 401.
This is game review through the relay, not remote engine control; a real phone
pass was not re-run in this slice.
