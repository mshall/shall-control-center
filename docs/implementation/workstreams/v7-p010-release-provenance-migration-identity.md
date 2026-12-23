# V7.1 P0-10 / R02 (SW-602) — release-provenance migration head/count identity fix

> **Status:** **FIXTURE_TESTED** — the post-0069 semantic regression is fixed
> **180/180** focused, keychain-free release-provenance tests pass (including
> the four previously failing suites). One adjacent validation suite still has
> its pre-existing, unrelated pinned `app.js` byte-size assertion (13/14).
> No full `npm test`; no Keychain / SecureStore / credentials test or module was
> imported or run.
> **Task ID:** `SW-602/P0-10/R02` · **Branch:** `swarm/v7-migration-0069-release-provenance-ordinal-fix` ·
> **Base:** `3aa3f402` · **As of:** 2026-12-23 (Asia/Dubai)

## 1. Finding

Migration `0069_v10_account_security` (68 files applied, `0068` unused) has
**head ordinal 69** but **68 applied rows**. The release-provenance adapter
mapped diagnostics `database.migrations` (the applied-row count) into
`databaseMigrationVersion`, and the core compared that string's leading ordinal
(68) with attested head ordinals (69) as if they were the same fact. A valid
post-0069 DB therefore turned `Verified` into `Mismatched`.

The same conflation affected the adapter/route and several canonical test
fixtures (they carried `migrations: 68` and head `0069_v10_account_security.sql`).

## 2. Fix (scope exact)

| File | Change |
|---|---|
| `packages/shall-product/src/releaseProvenance.js` | `databaseMigrationVersion` is now the canonical **head** (`schema_migrations.version`, `.sql` suffix stripped and case-folded); `databaseMigrationCount` is a separate optional applied-row count. Head compare uses the canonical head, not the ordinal. Counts compare with counts; a count above the head ordinal (or zero with a positive head) is a Mismatched `database_migration_count_inconsistent`. Other head/expected-head and count mismatches remain Mismatched (`database_migration_mismatch`, `database_schema_mismatch`). `databaseMigrationCount` is part of the identity diff and candidate summary. |
| `apps/local-runtime/src/releaseProvenanceAdapter.js` | Diagnostics `migrations` → `databaseMigrationCount`; diagnostics `migrationHead` (or an applied-version array's last string) → `databaseMigrationVersion`. Attestations may carry `databaseMigrationCount`. A `.sql`-suffixed head attestation is equal to the observed suffix-less head instead of creating a false `attestation_conflict`. |
| `apps/local-runtime/src/releaseRoute.js` | The real `databaseReadiness().migrations` array already holds the applied `schema_migrations.version` strings: the route now passes its length as the count and its last string as `details.migrationHead`. No new read, write, request input or dependency. |
| tests/docs | Canonical fixtures carry both `migrations: 68` and `migrationHead: '0069_v10_account_security'`; adapter fixtures carry the same head. New core / adapter / route cases assert the valid 0069+68 pairing and stale/wrong head/count rejection. Pre-fix sensitivity keeps the old adapter's count-as-version spelling only for the old adapter. Docs updated. |

No edit to `app.js`, `v3-client.js`, restore/backup, workspace, renderer, help,
migrations, package manifests, lockfiles or evidence JSON.

## 3. Contract notes (additive)

- `databaseMigrationVersion`: schema_migrations head (e.g.
  `0069_v10_account_security`); manifest spelling with `.sql` is equivalent.
  Its leading numeric prefix stays the **ordinal** (69) for update ordering.
- `databaseMigrationCount`: non-negative integer applied-row count (68 after
  0069). It is not an identity field on its own: a count without a head leaves
  `databaseMigrationVersion` missing → Unknown (honest, not Verified).
- Heads compare head-to-head, counts count-to-count. A missing count on one
  record does not block; a known differing count is a mismatch.
- Validation is pure: the evaluator does not read the migration directory.
  An uncontradicted head name is trusted as supplied. A count that is merely
  low but ≤ its head ordinal is accepted unless another record disagrees.
- New finding code: `database_migration_count_inconsistent` (Mismatched).

## 4. Tests (all targeted, keychain-free, synthetic/temp only)

Previously failing, now green:

| Suite | Result |
|---|---|
| `apps/local-runtime/test/v7-p010-release-provenance-identity-conflict-validation.test.js` | 8/8 pass |
| `apps/local-runtime/test/v7-p010-release-provenance-identity-conflict.test.js` | 11/11 pass |
| `apps/local-runtime/test/v7-p010-release-provenance-team-identity-validation.test.js` | 16/16 pass |
| `apps/local-runtime/test/v7-p010-release-provenance-beta-channel-validation.test.js` | 14/14 pass |

New cases:

- `packages/shall-product/test/releaseProvenance.test.js` — head 0069 + count 68
  Verified; `.sql` spelling equal; stale count 67 Mismatched; other head
  Mismatched; count 70 with ordinal 69 Mismatched; expected-head suffix equality.
- `apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js` — real
  adapter mapping of the fixture head/count: Verified; `.sql` attestation head
  Verified; stale count and other head Mismatched; impossible count Mismatched.
- `apps/local-runtime/test/v7-p010-release-provenance-migration-head-route.test.js`
  — route helper with the actual 68-file migration directory (last head
  `0069_v10_account_security`) keeps database check Verified; 70 entries with
  the same head is Mismatched.

Focused batch (17 files, one `node --test` invocation):
**180 tests · 180 pass · 0 fail**. Includes the core suite (34), adapter (18),
beta/team/identity suites, route/runtime suites, route fail-closed suites,
runtime-build-observation and build-observation-lows. The four non-live UI
suites add **20 tests · 17 pass · 3 opt-in skipped · 0 fail**.

Separate adjacent suite
`v7-p010-release-runtime-build-observation-validation.test.js`: **13/14 pass,
1 fail**. The failure is its pinned `app.js` byte size (`999901` expected,
`1001927` actual = base `3aa3f402`, file untouched). It is pre-existing and
unrelated to this fix. `v10-r01-packaged-release-adapter-validation.test.js`
is opt-in/skipped without its environment flag.

## 5. Limits

- Not qualified as Verified release evidence; this is FIXTURE_TESTED only.
- The evaluator trusts caller-supplied head names; it cannot prove the
  migration catalog from another record that consistently repeats a stale
  name/count. It does reject head-vs-head, count-vs-count, count>ordinal, and
  missing-head conditions.
- No Keychain/SecureStore/credential tests; no full `npm test` per task limit.
- Non-live only; no browser, network, real DB or installed app was touched.
