# Current-validation drift fix at 580ab2c7 — design-token pins + r03 rehearsal cleanup

> **Status:** **FIXED · TARGETED_TESTS_PASS (keychain-free)** · docs/tests only · no product source, no CI workflow edit · no GO claimed.
> **Task:** `CI-STABLE-VALIDATION` / SW-632 · **Branch:** `ci/stable-validation-finalization` · **Base:** `580ab2c7`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

## 1. Failures observed at 580ab2c7

Running the four non-Linux current-validation files produced 5 failures (29 tests: 22 pass /
5 fail / 2 opt-in skips):

| Test | Failure | Cause |
|---|---|---|
| `v10-p101-design-token-conformance.test.js` | `rawHex.css.occurrences` expected **155** / actual **143** | **w586** (`4a4fe62c`) replaced the fixed-dark rich code-block/diff hex literals with token vars: 12 hex occurrences disappeared (outside-theme 25→13, unique 20→13, lines 10→7, overall unique 118→111, lines 113→110; in-theme 130/102 unchanged). The pin still recorded the w406 baseline. |
| `v10-p101-token-integration.test.js` | `[dir=rtl]` selectors expected **3** / actual **6** | **w610** (`9b402ba0`) appended 3 RTL sidebar-drawer mirror selectors (`html[dir=rtl] #v3-sidebar`, `.v3-app.sidebar-open #v3-sidebar` and the mobile media rule) after the 3 original Arabic-typography/switch-thumb rules. |
| `v10-p101-token-integration-independent-audit.test.js` | static audit `rtl.selectorCount` expected **3** / actual **6** | Same w610 change. The independent static audit also computed `logicalMarginPaddingMentions` 53→**59** (the w610 rules add logical inset/padding declarations). |
| `v10-r03-synthetic-portfolio-rehearsal.test.js` | committed-evidence projection differs: fresh `cleanup.remainingSamePrefixEntries` **1** vs committed **0**; cleanup assertion 1 !== 0 | The count scanned all of `os.tmpdir()` for `shall-v10-r03-sw352-*`. A **pre-existing same-prefix leftover directory** on this host (`TMPDIR/shall-v10-r03-sw352-Ww1a70`, created earlier, contents `synthetic-rehearsal/`) is environment state, not this rehearsal's output. The rehearsal's own root was correctly removed (`removed:true`, `existsAfterRemoval:false`). |

The r03 leftover was verified before the fix: `ls` showed a directory dated earlier than the run,
owned by the same user, with `synthetic-rehearsal/{repos,scratch}` only. It was **not deleted**;
the test was made robust while the leftover was present (so the fix is demonstrated against the
polluted environment).

## 2. What changed (pins only — intent preserved)

### 2.1 Design-token baseline (w586 + w610)

Exact baselines at `580ab2c7` (same extraction regressions, no tolerance added):

| Value | w406 pin | Current | Since |
|---|---:|---:|---|
| `rawHex.css.occurrences` | 155 | **143** | w586 |
| `rawHex.css.unique` | 118 | **111** | w586 |
| `rawHex.css.lines` | 113 | **110** | w586 |
| `rawHex.css.inThemeBlocks` | 130 | 130 | unchanged |
| `rawHex.css.inThemeBlocksUnique` | 102 | 102 | unchanged |
| `rawHex.css.outsideThemeBlocks` | 25 | **13** | w586 |
| `rawHex.css.outsideThemeBlocksUnique` | 20 | **13** | w586 |
| `rawHex.css.outsideThemeBlockLines` | 10 | **7** | w586 |
| `rawHex.client` (occurrences / unique / lines) | 52 / 41 / 23 | unchanged | — |
| `cssCustomProperties.count` | 166 | unchanged | — |
| `rtl.selectorCount` | 3 | **6** | w610 |
| `rtl.logicalMarginPaddingMentions` (independent audit) | 53 | **59** | w610 |

- `v10-p101-design-token-conformance.test.js`: five raw-hex pins and the static RTL pin moved to
  the values above; the inline live-evidence narrative was corrected (6 `[dir=rtl]` selectors; raw
  hex wording now names QR/toast/Google button rather than the tokenised code blocks). The
  "every raw hex is still counted exactly, no averaging" intent is unchanged.
- `v10-p101-token-integration.test.js`: `rtlSelectors.length` 3→6 with the reason in the message.
  The zero-physical-directional-declaration assertion is unchanged and still passes (w610 used
  logical inset + transform).
- `v10-p101-token-integration-independent-audit.test.js`: static assertions updated to
  143/111/110, 13/13/7, `selectorCount` 6, `selectors.length` 6, logical mentions 59; two extra
  assertions pin the new `#v3-sidebar` / `.v3-app.sidebar-open #v3-sidebar` mirror rules. The
  opt-in **live Chromium** test was **not run**; its historical comparison against the w406
  evidence file is left as the w422-era audit record (the source has since moved by w586/w610).
- No `options`, no rel-axed regex, no skip added; the same 166 custom-property, status, motion,
  contrast and negative-control assertions remain.

### 2.2 r03 rehearsal cleanup count — scope it to this run

`before()` now snapshots the pre-existing same-prefix entries from `os.tmpdir()` before creating
its own `mkdtempSync` root, and `remainingSamePrefixEntries` counts only entries with the prefix
that were **not** in that snapshot. The assertion still requires **0** new same-prefix entries
after removal. The committed evidence (0) stays valid and byte-identical; no field value changed.
This is a scoping correction (do not attribute a foreign/old temp dir to this rehearsal), not a
relaxation: the rehearsal still asserts its own root is removed, `existsAfterRemoval:false`, and
`removed:true`.

## 3. Verification (targeted, keychain-free)

```bash
node --test apps/local-runtime/test/v10-p101-design-token-conformance.test.js \
  apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js \
  apps/local-runtime/test/v10-p101-token-integration.test.js \
  apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js
# 29 tests · 27 pass · 0 fail · 2 skipped (opt-in live Chromium) · exit 0
```

The r03 file passed **with the pre-existing leftover directory still present in `os.tmpdir()`**
(so the environment-dependence is genuinely removed, not hidden by cleaning the host). The two
opt-in live Chromium tests remain skipped by default and were not run; no full `npm test`, no
Keychain/SecureStore/credentials test.

## 4. Limits

- Static pins only for the token tests; the opt-in live Chromium audits (2 skips) were not rerun.
- The independent-audit live section still compares the current source against the w406 evidence
  file (`claimsComparison`); that historical comparison is not refreshed here and would report the
  w586/w610 deltas if the opt-in live flag is set. No live audit result is claimed.
- The foreign r03 leftover directory was left in place; it is not part of the repository.
- No product source, CI workflow, README or ledger counts changed by this drift fix (ledger/CP
  docs are changed by SW-632 separately).
