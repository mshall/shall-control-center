# V7.1 P0-12 / SW-484 / W378-G2 — update signing/provenance gate

**Status:** **FIXTURE_TESTED** (route-level fail-closed signing gate; synthetic Ed25519 fixture, temp runtime owner loopback). **No production key is bundled and no real release was signed.** W378-G2 is mitigated at the update-route boundary but **not fully closed** (no production trusted-key provisioning, no real codesign/notarization, CLI/direct engine path not gated); W378-G3 is partially addressed at the gate (signer/team pinning) with the releaseProvenance model still unchanged; W378-G4 is **unchanged / OPEN**.
**Task:** `SW-484/P0-10/W378-G2` · **Branch:** `swarm/v7-p012-update-signing-provenance-gate` · **Base:** `1a687fe5`
**Worktree:** `.worktrees/worker-484-update-signing-gate` · **As of:** 2026-12-23 (Asia/Dubai) · **No GO claimed.**

## 1. What changed (scoped files)

| File | Change |
|---|---|
| `packages/shall-product/src/updateSigning.js` | **NEW** pure module: detached signature envelope schema, domain-separated Ed25519 payload builder, `normalizeUpdateSigningTrust`, `verifyUpdateSignatureEnvelope`. Only import is `node:crypto`; no FS, no network, no bundled key. |
| `apps/local-runtime/src/updateSigningGate.js` | **NEW** read-only runtime gate: `createUpdateSigningGate({ trustedKeys, now })` with `verifySource` / `verifyPreview` / `verifyApply`. Reads only (`lstat`, `realpath`, `readFileSync`, `readdirSync`); no write/network/child process. |
| `apps/local-runtime/src/app.js` | Minimal wiring only: import, `createApp({ updateSigningTrust })` option, gate + refusal mapper, one gate call before the engine in `POST /api/v1/updates/{check,preview,apply}`. **Line count stays exactly 16276** (`< 16277`). |
| `scripts/shall-updates.mjs` | `stageCandidate` copies the optional `manifest.sig.json` bytes into the staged candidate (so preview/apply can re-verify the staged copy). The engine does **not** verify signatures itself; the route gate does. Engine content-hash checks remain unchanged. +12 lines. |
| `apps/local-runtime/test/updateSigningTestKit.js` | **NEW** test-only in-memory Ed25519 fixture helper (no committed key). |
| `apps/local-runtime/test/v7-p012-update-signing-provenance-gate.test.js` | **NEW** 7 tests; real temp runtime + owner-loopback IdP, signed synthetic candidate, tamper/controls, missing-verifier fail-closed. |
| `apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js` | Related fixture update: sign `writeCandidate` bytes, inject the test trusted key, adjust C07 pending-consent expectation for the read-only gate. |
| `apps/local-runtime/test/v64-bundle-status.test.js` | Related fixture update: inject test trusted key; sign synthetic candidates. |
| `apps/local-runtime/test/v65-plugin-update-api.test.js` | Related fixture update: inject test trusted key; sign synthetic candidate. |
| `apps/local-runtime/test/v64-updates.test.js` | Static import allowlist adds the pure `updateSigning.js` module (no network/FS import added). |
| `docs/implementation/workstreams/v7-p012-update-signing-provenance-gate.md` | **NEW** this handoff. |

No `v3-client`, no manifest schema change (an inline manifest `signing` field is still rejected by `validateUpdateManifest`), no lockfile, no dependency, no real key, no real update/download/install.

## 2. Trust contract (injectable, no bundled production key)

`createApp({ updateSigningTrust: { trustedKeys: [{ keyId, publicKey, signerId, teamId }], now?: () => Date } })`

- `trustedKeys` pins each public key to an exact `signerId` **and** `teamId`; the envelope must carry that `keyId` and identity.
- `now` is injectable for expiry tests; default is the real clock.
- Default/absent/empty/invalid `updateSigningTrust` **fails closed**: `503` / `update_signing_unavailable` on check, preview and apply. A missing verifier is never a pass.
- No production key exists in the repo. An operator/release pipeline must inject trust externally before any update can proceed; until then all candidate updates are denied (safe default).

### Envelope (`manifest.sig.json`, alongside the unchanged strict `manifest.json`)

Detached JSON with `schema: shall-update-signature`, `schemaVersion: 1`, `algorithm: ed25519`, `keyId`, `signer: { id, teamId }`, `channel`, `subject: { manifestSha256, version, artifactsDigest }`, `issuedAt`, `expiresAt`, `signature` (canonical base64 64-byte Ed25519).

The signed payload is domain-separated (`shall-update-signature/v1`) and newline-delimited over algorithm, keyId, signer id, team id, channel, manifest sha256, version, artifact metadata digest, issuedAt and expiresAt. Control characters are rejected so fields cannot be shifted. Binding all of these means changing the manifest bytes, version, channel, artifact metadata, signer/team, signature bytes or expiry invalidates verification.

**Refusal codes:** `update_signature_missing`, `update_signature_invalid`, `update_signature_unknown_signer`, `update_signature_expired`, `update_signature_not_yet_valid`, `update_signature_channel_mismatch`, `update_signature_manifest_mismatch`, `update_signature_artifact_mismatch`, `update_signing_unavailable`. Engine-compatible refusals are preserved where applicable (`channel_mismatch`, `artifact_sha256_mismatch`, `candidate_integrity_failed` + `cause` on apply, etc.).

## 3. Route coverage and ordering (before any side effect)

| Route | Gate behavior |
|---|---|
| `GET /api/v1/updates/status` | **Unchanged**. No gate, no key needed; remains read-only (tested tree snapshot). |
| `POST /api/v1/updates/check` | `verifySource` runs after auth/source selection and **before `checkUpdatesNow`**: no lock/recovery/audit/staging write on refusal. Verifies manifest schema, install channel, artifact size/sha256, detached envelope, signer/team, expiry, digest bindings. |
| `POST /api/v1/updates/preview` | `verifyPreview` runs after body/candidate validation and **before `previewUpdates`**: no consent removal, audit, lock/recovery write. Resolves the single staged candidate when `candidateId` is omitted; re-verifies staged manifest, artifacts and signature envelope. |
| `POST /api/v1/updates/apply` | `verifyApply` runs after the existing boundary sink gate and **before `applyUpdates`**: no token consumption, backup, journal, app swap or install write. Re-verifies the consented staged candidate with its signature. If there is no readable pending consent (or the supplied candidate id differs), the gate defers to the engine's own `consent_required` / `consent_invalid` refusal, which still fails closed. |
| `POST /api/v1/updates/rollback` / `channel` | **Unchanged**, owner-only. They are not candidate-install paths: rollback restores a local backup ledger entry already made from an installed app; channel is configuration and has no candidate. No signature gate added. |
| Plugin/model install routes | Out of scope for the W378-G2 content-update gate; unchanged. |

The gate is read-only by construction. Tests snapshot the entire managed install root (app, data, state, candidates, backups) before and after every denial and assert byte/mode equality: e.g. a tampered apply leaves `pending-consent.json` untouched (the gate is before the engine that would consume it); the consent still expires or can be used only with the exact consented manifest digest, and the engine re-checks the consented digest on apply.

**Staged-copy re-verification:** `stageCandidate` copies `manifest.sig.json` byte-identically (regular file, ≤64 KiB, non-symlink) beside the staged manifest. A source candidate that changes between check and staging still cannot install: preview and apply re-verify the staged copy against the signed digest. Staged artifact tamper gives `artifact_sha256_mismatch` at preview (consent null, `blockers[0].gate === 'candidate'`) and `candidate_integrity_failed` / `cause: artifact_sha256_mismatch` at apply. Staged manifest digest tamper is refused at preview.

## 4. W378 residual (honest)

| Id | Status after SW-484 | What is covered | What remains open |
|---|---|---|---|
| **W378-G2** (High) | **MITIGATED at content-update routes — FIXTURE_TESTED, not fully closed** | `check` / `preview` / `apply` fail closed without a verified detached Ed25519 signature + trusted signer/team + manifest/artifact channel + expiry; unsigned/forged/unknown signer/expired/tampered digest/channel/artifact mismatch are denied before engine work with tree-unchanged proofs. No bundled production key; missing verifier → 503. | No production trusted public key is provisioned here and no real signed/notarized artifact was produced. No Apple `codesign`/`notarytool`/Gatekeeper or Windows Authenticode verification, no certificate chain / revocation / transparency / timestamp authority. The CLI and direct `scripts/shall-updates.mjs` API (and other installers) are **not** signature-gated; only the owner `/api/v1/updates/*` candidate routes are. `releaseProvenance` evaluator is not consulted by the gate. Production still denies updates until an external trust registry is injected. |
| **W378-G3** (Medium) | **PARTIAL at the update gate; releaseProvenance model still OPEN** | The detached envelope carries `signer.id` + `signer.teamId`, pinned by the injected trusted key; a different key/team/id is denied `update_signature_unknown_signer`. | `packages/shall-product/src/releaseProvenance.js` still normalises signing to booleans and ignores `teamIdentifier`; no codesign/certificate identity or Windows Authenticode. A trusted key is a possession check only; identity documents behind it are not verified. |
| **W378-G4** (Medium) | **OPEN — unchanged** | The gate binds the manifest digest, version, channel and artifact metadata/digests to the signed envelope. | No runtime build/commit/channel/artifact observation exists; health/diagnostics still report version `0.1.0` only. A same-version rebuilt binary is indistinguishable. `releaseProvenance` still models only `stable|development` (beta stays `channel_unsupported`). |

Also unchanged: W378-G1 runtime provenance wiring status at base (read-only provenance route already present from earlier work), W378-G5 fixture-only limits, W378-G6 dev-source honesty. No new GO.

## 5. Tests / evidence (final runs, 2026-12-23 GST)

| Run | Result |
|---|---|
| NEW `v7-p012-update-signing-provenance-gate.test.js` | **7 tests, 7 pass, 0 fail, 0 skipped** — real temp runtime + temp SQLite through migrations + temp dataDir + gated loopback IdP owner; signed check→preview→apply; missing verifier 503 fail-closed with whole-root snapshot unchanged; 13 refusal scenarios at check; source + staged artifact tamper at check/preview/apply; staged manifest digest tamper; expiry at apply via injected clock; pure verifier contract + no bundled key/network imports. |
| Related update/provenance suites (new test + `v64-updates`, `v64-updates-apply-e2e`, `v64-update-center-ui`, `v64-appbundle-refuse`, `v64-app-bundle-updater`, `v64-bundle-status`, `v65-plugin-update-api`, `v7-p010-release-provenance-runtime`, `v7-p010-release-provenance-route`, `v7-p010-release-route-failclosed{,-independent}`, `v7-p010-release-route-independent`) | **129 tests, 128 pass, 0 fail, 1 skipped** (the opt-in live Chromium updates E2E). Exit 0. |
| `@shall/local-runtime` full package (`node --test test/*.test.js`) | 2439 tests, 2362 pass, **6 fail**, 71 skipped, 0 cancelled. All 6 are pre-existing at base and unrelated to this diff (see below). |
| `@shall/shall-product` full package (`node --test test/*.test.js`) | **1463 tests, 1463 pass, 0 fail, 0 skipped**. Exit 0. |
| Root `npm test` (all 26 workspaces) | 26 summaries, **4562 tests, 4483 pass, 6 fail, 73 skipped, 0 cancelled**, exit 1 — the same six pre-existing failures. No new failure from this change. |
| `npm run secret-scan` (after staging new files) | passed, 1943 tracked text files, **0 findings**. |

**The six pre-existing failures (not introduced by SW-484; not a GO):**

1. `v10-r01-real-source-manifest.test.js` — its evidence says "main-generated evidence must be checked on that main branch"; fails on this non-main worktree branch (`git branch --show-current` guard).
2–3. `v10-r05-additional-fault-evidence.test.js`, `v10-r05-watchdog-quota-validation.test.js` — recorded `apps/local-runtime/src/app.js` fingerprint is stale even at base: `git show 1a687fe5:apps/local-runtime/src/app.js` is 997382 bytes while the evidence records 997349. Our minimal wiring makes the current file 998704 bytes (still exactly 16276 lines); no shared fingerprint evidence was rewritten in this scoped task.
4–6. `v7-p108-project-health-route-wired-validation.test.js` — three W458 assertions expect old "open finding" behaviour from untouched project-health modules; actual base code now returns `unsafe_response` / `invalid_configuration` etc. These modules were not modified by SW-484.

The pre-existing failures were observed in both the full package run and root `npm test`; the update/signing-specific suites above are 0-fail. The two opt-in live E2E suites remain skipped (not a pass).

## 6. Commands

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p012-update-signing-provenance-gate.test.js
node --test --test-reporter=spec apps/local-runtime/test/v64-updates.test.js \
  apps/local-runtime/test/v64-updates-apply-e2e.test.js \
  apps/local-runtime/test/v64-update-center-ui.test.js \
  apps/local-runtime/test/v64-appbundle-refuse.test.js \
  apps/local-runtime/test/v64-app-bundle-updater.test.js \
  apps/local-runtime/test/v64-bundle-status.test.js \
  apps/local-runtime/test/v65-plugin-update-api.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-route.test.js
cd packages/shall-product && node --test test/*.test.js
npm test
npm run secret-scan
```

## 7. Limits (explicitly not claimed)

- Synthetic in-memory Ed25519 keys only; generated per test process via `updateSigningTestKit.js`; no key material is committed or bundled.
- No real download, no network (loopback IdP is the only hop, and update route fetches are trapped to 0), no real installer, no `.app`/bundle update, no real owner data, no real signing/notarization.
- The gate proves possession of the injected key and exact byte/metadata binding of the candidate; it does not prove real-world publisher identity, key custody, revocation or build provenance (G3/G4).
- Default production behavior is to deny updates (`503 update_signing_unavailable`) until trust is injected externally; this is intentional fail-closed behavior, not a completed release signing setup.
- Unrelated known environment/evidence checks: full-suite fingerprint-refresh tests bind the exact `app.js` bytes of prior evidence (see §5 actual counts); this task did not regenerate shared fingerprint evidence because its file scope was limited to the update modules/tests/this doc. W458 project-health validation failures and the branch-name evidence test are outside this change's modules.

## 8. Next steps for the Lead

1. Decide the production trust path: inject `updateSigningTrust` from release configuration, ideally provisioned from the signed release pipeline; keep no key in the repo.
2. If release-grade provenance is required, add a real `codesign`/notary/Authenticode observation path and wire `releaseProvenance` team identity + runtime build/channel/artifact facts (W378-G3/G4); this gate is a content-update signature boundary, not a substitute.
3. Consider gating the CLI/direct engine path with the same verifier, or explicitly declare it an operator-only local trust boundary.
4. Refresh shared `app.js` fingerprint evidence (W417/W434/W436 chain) once app.js changes are integrated if the full-suite evidence checks must be green; do not weaken those checks.
