# V10 H04/H05 — Contextual help registry and answer contract (pure core)

**Status:** **BUILT · FIXTURE_TESTED — pure contract only. NOT wired, NOT delivery, NOT H04/H05 complete.**
**Branch:** `swarm/v10-h04-contextual-help` · **Base:** `64fea9e15a2beeffd91c2cdf13102c2201edad69`
**Worktree:** `.worktrees/worker-296-contextual-help` · **Task:** SW-296 / H04 / H05 · **Tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
**Evidence label:** FIXTURE_TESTED — pure module + `node:test` fixtures only. No UI, runtime, route, database, app.js, v3-client or docs/help change was made or exercised.

## 1. Scope — three NEW files only

| File | Change |
|---|---|
| `packages/shall-product/src/contextualHelp.js` | **NEW** — pure contextual-help registry, validator, locale fallback, answer contract, Steer-stage and Full-Admin explainers |
| `packages/shall-product/test/contextualHelp.test.js` | **NEW** — 19 focused `node:test` tests |
| `docs/implementation/workstreams/v10-h04-contextual-help.md` | **NEW** — this handoff |

**No existing file was modified.** No `index.js` re-export change. `packages/shall-product/src/helpCenter.js`, `packages/shall-product/test/helpCenter*` and `docs/help/**` (owned by w292/w300) were **not** read for editing, imported or changed. No `app.js` / `v3-client.js` / route / scheduler / runtime / settings-registry change. The module has **no imports at all** (not even `node:crypto`); it does not read clocks, randomness, `process.env`, files, network or storage.

Import until the Lead adds a re-export:

```js
import {
  answerContextualHelp,
  explainSteerStage,
  explainFullAdmin,
  checkContextualHelpRegistry,
} from '@shall/shall-product/src/contextualHelp.js';
```

## 2. Governing text read

- `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` **§16** (V10 mandatory help and release qualification, H01–H08 / R01–R08) — read in full for the helper section; **H04** and **H05** row text is the acceptance anchor.
- `reports/evidence/v10-help-release-incorporation-2026-12-23.json` — incorporation only, not delivery; stable help IDs / `data-help-id` hooks; no real Kiorly access; zero incremental spend.
- H04: contextual `?` next to principal sections, unfamiliar decisions and consequential controls (including disabled control, permission mode, model/destination, plugin grants, workspace boundaries, queue actions, remote access, destructive/recovery); critical consequences visible before confirm; short plain answer plus exact article section; explain what/when/how/prerequisites/scope/data destination/cost/effect/success/undo/recovery/irreversibility; Steer submission vs delivery vs incorporation vs completion; Full Admin hard boundaries; help never triggers the described action.
- H05: keyboard/screen-reader/Escape/focus return/zoom/reduced motion/light-dark/narrow touch/RTL; no hover-only; help never submits prompt/action; sanitized examples; no secrets/real project content.
- Lead contract (2026-12-23): help source uses locale-independent article id/slug + anchors; w300 is expanding content concurrently, so **do not depend on its file**. Use stable `articleRef = { source: 'shall.help.source.v1', articleId, slug, anchor, locale, fallbackUsed }` and a deterministic `deepLink` such as `help://article/<articleId>?lang=<locale>#<anchor>`. Keep section-anchor validation injected/generic; no hard-coded missing articles.

## 3. API surface

All functions are pure; returns are deep-frozen. Throws only `ContextualHelpError` with a stable `.code` for malformed input/options; a well-formed but unmapped context returns a structured miss.

| Export | Purpose |
|---|---|
| `answerContextualHelp(context, { registry }?)` / `resolveContextualHelp` | Resolve one context to the frozen answer contract (alias names the verb explicitly) |
| `explainSteerStage(stage, { locale?, registry? }?)` | One Steer stage: `submission` / `delivery` / `incorporation` / `completion` |
| `explainSteerStages({ locale?, registry? }?)` | All four stages, fixed order |
| `explainFullAdmin({ locale?, registry? }?)` | Full Admin answer + localized hard-boundary array + never-grantable actions |
| `fullAdminBoundariesForLocale(locale?)` | Localized `[{ id, text }]` hard-boundary list |
| `checkContextualHelpRegistry({ entries?, content?, requiredLocales?, enforceCoverage?, anchorExists? }?)` | Non-throwing structural + coverage validation report (`{ ok, errors, coverage, summary }`) |
| `createContextualHelpRegistry({...})` | Validate then build an immutable registry; throws `invalid_registry` with `.details.errors` |
| `getDefaultContextualHelpRegistry()` / `CONTEXTUAL_HELP_REGISTRY` | The validated bundled registry (45 entries / 28 content sets) |
| `listContextualHelpEntries({ registry }?)` | Sorted frozen entry metadata (helpId, selectors, articleRef, tier) for UI hooks/coverage |
| `resolveHelpLocale(requestedLocale, availableLocales)` | Explicit locale fallback record |
| `buildHelpDeepLink({ articleId, anchor, locale })` | `help://article/<articleId>?lang=<locale>#<anchor>` |
| `localeDirection(locale)` | `rtl` for ar/he/fa/ur/yi/ps/sd bases, else `ltr` |
| `scanHelpText(text)` / `sanitizeHelpExample(text)` | Secret-shaped content detector (rule ids only, never echoes the value) and `[REDACTED]` sanitizer |
| `ContextualHelpError` | Typed error: `.code`, optional `.details` |

Constants: `CONTEXTUAL_HELP_VERSION = 1`, `CONTEXTUAL_HELP_SCHEMA = 'shall.contextualHelp.answer.v1'`, `CONTEXTUAL_HELP_REGISTRY_SCHEMA = 'shall.contextualHelp.registry.v1'`, `CONTEXTUAL_HELP_SOURCE_ID = 'shall.help.source.v1'`, `CONTEXTUAL_HELP_LOCALES = ['en','ar']`, `CONTEXTUAL_HELP_REQUIRED_SECTIONS` (12), `CONTEXTUAL_HELP_TOPICS` (7), `CONTEXTUAL_HELP_REQUIRED_SURFACES` (7), `CONTEXTUAL_HELP_REQUIRED_DISABLED_HELP_IDS` (2), `CONTEXTUAL_HELP_CAPABILITIES`, `STEER_STAGE_ORDER`, `STEER_STAGE_HELP_IDS`, `FULL_ADMIN_HELP_ID`, `FULL_ADMIN_NEVER_GRANTABLE_ACTIONS`, `FULL_ADMIN_BOUNDARIES`, `CONTEXTUAL_HELP_ENTRIES`, `CONTEXTUAL_HELP_CONTENT`.

### Context selectors

`context` must be a plain object with only these keys: `helpId` **or** `surface` + optional `control` + optional `action` + optional `state` **or** `confirmation`; optional `locale`. Unknown keys, getters (rejected by property descriptor without invoking them), functions, non-string values and conflicting selector combinations throw `invalid_context` / `invalid_locale`.

```js
answerContextualHelp({ surface: 'queue', control: 'send-now' });
answerContextualHelp({ surface: 'queue', control: 'send-now', state: 'disabled' });
answerContextualHelp({ surface: 'chat', control: 'steer', action: 'incorporation' });
answerContextualHelp({ confirmation: 'queue-action' });
answerContextualHelp({ helpId: 'settings.permissions.full-admin', locale: 'ar-EG' });
```

Precedence: exact selector tuple → state fallback to the general (state-less) entry only when no disabled-specific entry exists; `action` must match exactly (no silent fallback). Unknown well-formed context → `{ ok:false, code:'help_not_mapped', capabilities, actionTaken:'none', sideEffects:'none' }` — no throw, no answer, no action.

### Success answer fields

`ok`, `schema`, `version`, `helpId` (also `dataHelpId`), `kind` (`surface`|`control`|`confirmation`), `tier` (`routine`|`consequential`), `topic`, `state`, `stage`, `title`, **`plainAnswer`**, **`sections`** (all 12), `examples`, **`articleRef`**, `articleAnchor` (`<articleId>#<anchor>`), **`deepLink`**, `locale`, `requestedLocale`, `direction`, `fallbackUsed`, `fallbackReason`, `fallbackChain`, `availableLocales`, `translationFallback`, `fallbackNotice`, **`capabilities`**, `actionTaken: 'none'`, `sideEffects: 'none'`, **`a11y`**, `presentation` (`placement: 'confirmation'|'inline'`, `showBeforeConfirm` true for both confirmation entries and consequential controls, `consequenceSections`, `groupRoutineWhenClear`).

`articleRef` has exactly the contract keys in this order: `source` (`'shall.help.source.v1'`), `articleId`, `slug`, `anchor`, `locale`, `fallbackUsed`.

## 4. Bundled registry coverage

`checkContextualHelpRegistry()` on the default registry:

- **45 help entries** / 45 unique helpIds: 7 confirmation + 7 surface + 31 control; 31 consequential, 14 routine; 2 disabled-state variants.
- **28 content sets** → 56 localized blocks (en + ar), **672** required-section strings (28 × 2 × 12), 56 synthetic examples, 896 scanned text fields.
- **7/7** H04 confirmation topics mapped to `confirm.<topic>`.
- **7/7** required surfaces covered.
- **2/2** required disabled helpIds present (`chat.steer.disabled`, `queue.send-now.disabled`).
- Result: `ok: true`, `errors: []`, `coverage.ok: true`.

Confirmation topics → helpId → anchor: `permission-mode` → `confirm.permission-mode` → `permissions-and-access#permission-mode`; `model-destination` → `confirm.model-destination` → `models-and-routing#model-destination`; `plugin-grant` → `confirm.plugin-grant` → `plugins-and-permissions#plugin-grants`; `workspace-boundary` → `confirm.workspace-boundary` → `workspaces-and-isolation#workspace-boundaries`; `queue-action` → `confirm.queue-action` → `queue-and-execution#queue-confirmation`; `remote-access` → `confirm.remote-access` → `remote-control#remote-access`; `destructive-recovery` → `confirm.destructive-recovery` → `backup-and-recovery#destructive-actions`.

### Article and anchor map (9 articles)

| Article id / slug | Anchors |
|---|---|
| `backup-and-recovery` | `destructive-actions`, `overview` |
| `chat-and-steer` | `overview`, `steer`, `steer-completion`, `steer-delivery`, `steer-disabled`, `steer-incorporation`, `steer-submission` |
| `emergency-stop-and-recovery` | `overview` |
| `models-and-routing` | `model-destination` |
| `permissions-and-access` | `full-admin-boundaries`, `overview`, `permission-mode` |
| `plugins-and-permissions` | `overview`, `plugin-grants` |
| `queue-and-execution` | `cancel`, `delete`, `edit-retry-reorder`, `overview`, `pause-resume`, `queue-confirmation`, `send-now`, `send-now-disabled` |
| `remote-control` | `overview`, `remote-access` |
| `workspaces-and-isolation` | `overview`, `workspace-boundaries` |

Entry families (stable helpIds): `confirm.*` (7); `surface.chat|queue|settings.permissions|settings.plugins|remote|workspace|backup` (7); `settings.permissions.mode|full-admin`; `chat.model`; `settings.models.default-model|routing`; `settings.plugins.grant|allow-unverified|revoke`; `workspace.switch|isolation|delete`; `remote.scopes|pair|revoke-device`; `backup.restore`; `chat.emergency-stop`; `chat.steer`; `chat.steer.stage.submission|delivery|incorporation|completion`; `chat.steer.disabled`; `queue.send-now`; `queue.send-now.disabled`; `queue.pause|resume|cancel|delete|edit|retry|reorder`.

These article ids/slugs/anchors are locale-independent and are **declarations** of the contract, not proof that a helpCenter article exists. Existence is checked by the injected validator (below) once the help source is wired.

## 5. Required-section validation

`CONTEXTUAL_HELP_REQUIRED_SECTIONS` (12, order fixed): `what`, `when`, `how`, `prerequisites`, `scope`, `dataDestination`, `cost`, `effect`, `success`, `undo`, `recovery`, `irreversibility`.

`checkContextualHelpRegistry` checks, for every **referenced** content set and every required locale: `title`, `plainAnswer`, all 12 non-empty string sections, at least one `{title, body}` example, valid `articleId`/`slug`/`anchor` kebab tokens, normalized locale keys, no duplicate helpId, no duplicate selector match, no duplicate confirmation topic, confirmation entries use `topic` only. Errors are data (`{ code, message, ... }`), never thrown by the check; `createContextualHelpRegistry` throws `ContextualHelpError('invalid_registry', …, { errors })` when the report is not ok. Codes include `missing_section`, `empty_section`, `missing_title`, `missing_plain_answer`, `missing_examples`, `text_too_long`, `invalid_article_ref`, `duplicate_help_id`, `duplicate_match`, `duplicate_confirmation_topic`, `invalid_confirmation_topic`, `missing_content`, `invalid_surface`, `invalid_state`, `missing_translation`, `missing_default_locale`, `unsafe_text`, `anchor_missing`, `anchor_validator_error`, `invalid_required_locales`.

**Anchor existence is injected, generic, and optional** — no article list is hard-coded here and w292/w300 files are not imported:

```js
const report = checkContextualHelpRegistry({
  anchorExists: ({ contentId, articleId, slug, anchor }) =>
    helpCenter.resolveAnchor({ articleId, slug, anchor }) !== null,
});
// report.errors includes { code: 'anchor_missing', contentId, articleId, slug, anchor }
```

`anchorExists` is called once per referenced content set with a frozen descriptor; a thrown error becomes `anchor_validator_error`. Without it, anchor **syntax** is still validated (lowercase kebab-case) and the default registry validates; external existence remains the integration step. A `missing_section`/`anchor_missing` failure is covered by tests and blocks registry creation.

## 6. Locale fallback — explicit, never silent

`resolveHelpLocale` order: normalized requested tag → base language → `en`; `availableLocales` sorted; exact tag matches are no fallback. Fields on every answer:

| Situation | `locale` | `fallbackUsed` | `fallbackReason` | `fallbackChain` |
|---|---|---|---|---|
| request `en` | `en` | `false` | `null` | `['en']` |
| request `ar-EG` (ar exists) | `ar` | `true` | `region_to_base` | `['ar-eg','ar']` |
| request `fr-CA` | `en` | `true` | `language_to_default` | `['fr-ca','fr','en']` |
| request `ar` but only en content (custom registry) | `en` | `true` | `language_to_default` | `['ar','en']` |

Also emitted when fallback is used: `translationFallback: { from, to, reason }`, an explicit `fallbackNotice` string in the resolved language, and `articleRef.locale` / `articleRef.fallbackUsed`. `requestedLocale` is the normalized lower-case tag (e.g. `ar-eg`). `direction` and `a11y.dir` follow the resolved locale (`ar` → `rtl`). Missing translations are **validation errors** (`missing_translation`) under the default `requiredLocales: ['en','ar']`; a partial-translation custom registry can opt down to `requiredLocales: ['en']` and then answers must show the explicit fallback fields. Unknown locale tags throw `invalid_locale`; an empty available-locale list throws `no_available_locales`.

## 7. Steer — four distinct states, never conflated

| Stage | helpId | Anchor | What it means / what it does not mean |
|---|---|---|---|
| `submission` | `chat.steer.stage.submission` | `chat-and-steer#steer-submission` | Text accepted into the conversation/queue. Does **not** mean the running agent has seen it. |
| `delivery` | `chat.steer.stage.delivery` | `chat-and-steer#steer-delivery` | The active run has received it as an instruction (safe boundary). Does **not** mean the plan has changed. |
| `incorporation` | `chat.steer.stage.incorporation` | `chat-and-steer#steer-incorporation` | The agent's plan/next action visibly reflects it. Delivery is not incorporation; silence is not incorporation. |
| `completion` | `chat.steer.stage.completion` | `chat-and-steer#steer-completion` | The run/goal finishes with the steer applied and success criteria checked. The first three are not completion. |

`explainSteerStage(stage)` returns the normal answer plus `stage`, `stageOrder`, `stageIndex`; `explainSteerStages()` returns all four in the fixed order. The generic `chat.steer` control (`chat-and-steer#steer`) also states the four definitions in `sections.success`, explains that Steer is not a new prompt or a cancel, and that it does not undo earlier steps. `chat.steer.disabled` (`chat-and-steer#steer-disabled`) explains why the control can be disabled and that a disabled control sends nothing. Tests assert distinct helpIds/anchors and distinct per-stage wording (e.g. “Does not mean the running agent has seen it”, “Delivery is not incorporation”, “Submission, delivery and incorporation are not completion”).

## 8. Full Admin hard boundaries

`explainFullAdmin()` returns the `settings.permissions.full-admin` answer (all 12 sections, anchor `permissions-and-access#full-admin-boundaries`) plus `boundaries` (9 localized `{id,text}`) and `neverGrantableActions`. Stable boundary ids:

1. `explicit_time_bound_grant` — explicit, issued/expiry times, never a stored default.
2. `workspace_project_scoped` — named account/workspace/optional project and listed actions only.
3. `actual_membership_rechecked` — rechecked against actual workspace membership at every boundary.
4. `no_account_or_workspace_crossing` — never crosses account/workspace/project boundaries.
5. `no_governance_actions` — never grants members, workspace settings, billing, account or organization settings.
6. `no_policy_bypass` — does not bypass approvals, spending limits, egress/classification policy, emergency stop or workspace isolation.
7. `no_remote_full_admin` — never remotely grantable; remote scopes stay `view`, `submit_prompts`, `approve_scoped`, `emergency_stop`.
8. `revocable_and_expiring` — revocable at any time and expiring; next boundary check denies dependent work.
9. `no_retroactive_undo` — revocation/expiry does not undo already-executed actions.

`FULL_ADMIN_NEVER_GRANTABLE_ACTIONS = ['manage_members','manage_workspace','manage_billing','manage_account','manage_organization']`. The tests cross-check it against `executionPolicy.js`: it equals every `EXECUTION_ACTION_MATRIX` action with `category === 'govern'`, is disjoint from `FULL_ADMIN_GRANTABLE_ACTIONS`, and all names exist in the policy matrix. This is a fixture cross-check only; no runtime path was changed.

## 9. Accessibility metadata (contract fields only)

Every successful answer carries `a11y`: `lang`, `dir`; `trigger` (`id: help-trigger-<helpId>`, `dataHelpId`, `role: 'button'`, `type: 'button'`, localized `ariaLabel`, `ariaHaspopup: 'dialog'`, `ariaControls: help-panel-<helpId>`, `ariaExpanded: false`, `keyboardKeys: ['Enter','Space']`, `minTouchTargetCssPx: 44`, `hoverOnly: false`); `panel` (`role: 'dialog'`, `modal: false`, `labelledBy: help-title-<helpId>`, `describedBy: help-answer-<helpId>`, `headingLevel: 2`, localized close label, `closeKeys: ['Escape']`, `focusOnOpen`, `returnFocusTo`, `announceOnOpen: 'polite'`, `scrollLock: false`, `hoverOnly: false`); `keyboard` (open/close keys, `escapeCloses: true`, `focusTrap: false`, focus-return ids, `allActionsReachableByKeyboard: true`); `touch` (44 CSS px, narrow viewport, `hoverNotRequired: true`); `screenReader`; `motion` (`reducedMotionRespected: true`, `animationRequired: false`); `zoom` (`textZoomPercent: 200`, `reflowsAtCssPx: 320`, no horizontal scroll); `theme` (`followsLightDark: true`, `contrastNotByColorAlone: true`); `direction` (`rtl`, `logicalPropertiesOnly: true`); `localization`. These are **metadata for the future UI**; no DOM, real focus handling or screen-reader session was exercised here.

## 10. Safety — help never acts; examples are synthetic

- Every success and miss answer carries the same frozen `CONTEXTUAL_HELP_CAPABILITIES`: `readOnly: true`, `noAction: true`, and false for `invokesDescribedAction`, `submitsPrompts`, `writes`, `mutates`, `network`, `dispatches`, `changesPermissions`, `opensUi`; plus `actionTaken: 'none'`, `sideEffects: 'none'`.
- The query accepts plain-string selectors only. Extra keys (e.g. `execute`, `onConfirm`), getters and function values are rejected **without invocation** — covered by tests with spy functions/getters. No exported function is an executor; the module has no imports, no `Date.now`/`new Date`/`Math.random`, `fetch`, `eval` or `Function`; static source assertions cover this. Answers and nested structures are deeply frozen (mutation throws).
- Determinism: repeat calls are byte-identical JSON; input context can be frozen; default content/entries/registry are frozen; the registry is sorted by helpId. `createContextualHelpRegistry` deep-clones caller content before freezing so the caller's objects are not mutated.
- `scanHelpText` checks secret-shaped patterns: private-key blocks, Bearer tokens, provider `sk-…` keys, GitHub tokens, AWS access keys, JWTs, credential assignments (`password=…`, `token:…`, `api_key=…`), URLs with credentials, and absolute `/Users/<name>/` or `C:\Users\<name>\` home paths. It returns rule ids only, never the matched value.
- `sanitizeHelpExample` replaces any match with `[REDACTED]` and the result scans clean. Validation scans **all** default titles, plain answers, 12 sections and examples (896 fields); the default registry has 0 findings. An injected example with a Bearer token is rejected as `unsafe_text` with contentId/locale/field/rule and the secret value is **not** echoed; after sanitization the same registry passes. The repo secret scan passes on the tracked tree. Limits: pattern-based only; it cannot prove absence of arbitrary real project names or novel secret formats — examples are hand-written synthetic placeholders (`example-workspace`, `demo-file.txt`, `project-example`, `example.test`, `example-backup.zip`).

## 11. Integration seam (for the Lead, w292 helpCenter, w300 content)

1. **Article source:** w292/w300 may keep their own article ids/slugs/anchors. Supply `anchorExists` to `checkContextualHelpRegistry`/`createContextualHelpRegistry` (or call `checkContextualHelpRegistry({ anchorExists })` in a coverage gate) so every declared anchor is checked against the real source. Mismatches are `anchor_missing`.
2. **Deep link resolver:** `answer.articleRef` is the locale-resolved reference and `answer.deepLink` is the canonical `help://article/<articleId>?lang=<locale>#<anchor>` string. A UI may instead pass `articleRef` to the helpCenter resolve/build helper. `articleAnchor` is a convenience `<articleId>#<anchor>`.
3. **UI `?` trigger:** attach `data-help-id="<answer.helpId>"` (or use `a11y.trigger.dataHelpId` / `id` / `ariaControls`). On activation call `answerContextualHelp({ helpId, locale })`; render `title` + `plainAnswer`, the 12 `sections`, sanitized `examples` and the deep link. Never put the trigger inside a form submit path.
4. **Disabled control:** call with `{ surface, control, state: 'disabled' }`; render `answer.plainAnswer` and keep the control inert. No help call enables or clicks anything.
5. **Consequential confirmation:** call `{ confirmation: topic }` and render `presentation.consequenceSections` (effect, dataDestination, cost, irreversibility, undo, recovery) plus the plain answer **before** the confirm control. `showBeforeConfirm: true` for confirmations and consequential controls.
6. **Steer:** render the generic `chat.steer` help and the four stage answers; derive the current stage from the run state (`{surface:'chat',control:'steer',action:stage}` or `explainSteerStage(stage)`).
7. **Full Admin:** render `explainFullAdmin()` including `boundaries` and `neverGrantableActions` next to the permission mode control; this help is informational, not a grant path.
8. **A11y:** use `a11y.trigger`/`a11y.panel` ids, labels and keyboard/return-focus fields; implement Escape-close, focus return, zoom/reflow and reduced-motion handling in the UI. Those implementation behaviours remain **unbuilt** here.
9. **Re-export:** optional `packages/shall-product/src/index.js` export is left to the Lead; nothing imports this module yet.

## 12. Verification

Full-suite note: the first full run (while the shared machine was busy) reported 2809 tests / 2760 pass / 2 fail / 47 skipped — two unrelated `apps/local-runtime` timing failures (`v63-runtime-profile.test.js` duplicate-start process count; `v64-owner-migration.test.js` ECONNRESET). Both files passed in isolation (17/17) and the clean full rerun above passed with 0 fail. No file outside this workstream was changed; the full suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` with fresh timestamps, and that generated change was reverted (`git checkout --`) before commit.

Run from the worktree (`swarm/v10-h04-contextual-help`, base `64fea9e`):

```bash
node --test packages/shall-product/test/contextualHelp.test.js
node --test packages/shall-product/test/*.test.js
npm test
npm run secret-scan
```

Observed:

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/contextualHelp.test.js` | **19 tests, 19 pass, 0 fail**, 0 skipped |
| `node --test packages/shall-product/test/*.test.js` | **842 tests, 842 pass, 0 fail** (823 prior + 19 new), 0 skipped |
| `npm test` (full workspace) | **2809 tests, 2762 pass, 47 skipped, 0 fail**, exit 0 on the clean rerun (26 workspace suites) |
| `npm run secret-scan` | **passed — 1430 tracked text files, 0 findings** (current tree only) |

Test coverage highlights:

- default registry structural validation + 45 entries / 28 contents / 56 localized blocks / 672 required-section strings / 56 examples / 7 topics / 7 surfaces / 2 disabled variants; every entry resolves by helpId with all 12 sections in en + ar.
- missing `undo` section → precise `missing_section` and `createContextualHelpRegistry` throws; empty/wrong-type section rejected per locale.
- injected `anchorExists` called once per content set (28), false → `anchor_missing` with articleId/slug/anchor; throws → `anchor_validator_error`; bad anchor syntax rejected without validator.
- all seven confirmations distinct, with before-confirm consequence sections.
- selector precedence: surface / control / action / disabled state; state falls back only when no disabled variant; required disabled helpIds present.
- unmapped context returns explicit read-only miss; `__proto__`/`constructor` keys are not used for lookup.
- locale: exact no-fallback, `ar-EG` → `ar` region_to_base, `fr-CA` → `en` language_to_default, missing `ar` translation → explicit English fallback with notice/translationFallback; missing translations are validation errors; invalid locale throws.
- deterministic `articleRef` (6 contract keys) and deepLink; invalid article/anchor/locale refs throw.
- action-impersonation negatives: smuggled callbacks/getters never invoked, invalid_options rejected, answers/nested objects frozen, capability flags, static pure-module assertions.
- keyboard/touch/screen-reader/zoom/reduced-motion/light-dark/RTL metadata for en and ar.
- Steer four-stage semantics and distinct anchors/helpIds; disabled Steer cost/effect; Full Admin all 12 sections + 9 boundaries + cross-check against `executionPolicy.js` governance actions.
- secret-shaped samples detected (Bearer, provider key, GitHub, AWS, JWT, credential assignment, URL credentials, home path, private key block), sanitized to `[REDACTED]`, unsafe example rejected without echo, sanitize → valid; all default text scans clean.
- duplicate ids/matches/missing topics/missing content reported; coverage can be relaxed for partial registries only explicitly; determinism/inputs untouched/list sorted/frozen.

## 13. Honest limits / not delivered

1. **Pure core only, unwired.** No React/DOM rendering, event handlers, app.js/v3-client/route, settings-registry, Help Center, `data-help-id` hooks in real markup, or packaged UI. H04 UI delivery remains pending; H05 real keyboard/screen-reader/accessibility evidence remains pending. H04/H05 are **not** marked complete.
2. **No article source ownership.** No `docs/help` articles were created/edited; w292/w300 own that. The 9 article ids/slugs/anchors and 12-section texts are declared here; without the injected `anchorExists` callback this module cannot prove an anchor exists in the helpCenter source. Integration must pass that validator.
3. **Translations are authored in-repo (en + ar), not native/owner reviewed.** Arabic is MSA with English technical identifiers; wording may need review. No locales beyond en/ar are bundled. Required-locale gaps are validation errors; fallback is explicit and test-covered, but no localization QA claim is made.
4. **A11y is metadata, not behaviour.** The object describes roles, ids, key bindings, touch size, focus return, zoom/reflow, reduced motion, theme and RTL expectations. No browser/AT run, no focus-trap implementation, no real zoom or light-dark check was performed.
5. **No search, benchmark, coverage gate or UI wiring.** H06/H07/H08 and H01/H03 are out of scope; this is not a search index and has no performance evidence.
6. **Secret scanning is pattern-based.** It catches common credential shapes and real-looking home paths; it cannot guarantee the absence of arbitrary private names, novel secret formats or all real project content. Examples are synthetic by construction.
7. **Registry is static data.** `CONTEXTUAL_HELP_CONTENT`/`ENTRIES` are hand-authored; content updates require editing this module (no import from w300). `checkContextualHelpRegistry` validates referenced content only; unreferenced content is ignored. Custom registries may set `enforceCoverage:false`/`requiredLocales:['en']` deliberately; defaults enforce H04 coverage and en+ar.
8. **No action paths exist here.** Capabilities are fixed data; there is no executor to test against a real queue. Action-impersonation impossibility is demonstrated at the contract boundary (plain data only, no callbacks/getters invoked, pure source scan), not a runtime authorization proof.
9. **Full Admin boundary text is documentation derived from `executionPolicy.js` constants.** Tests cross-check governance/never-grantable sets, but help does not enforce policy; enforcement remains in the runtime/policy modules.
10. **No persistence/audit/telemetry.** Help queries are in-memory pure calls; no query logs or analytics.

## 14. Handoff

- **Lead:** review/merge `swarm/v10-h04-contextual-help`; add optional re-export to `packages/shall-product/src/index.js` if desired (not done here); register tree/task evidence for SW-296/H04/H05; route the integration mapper above to the w292/w300 owners.
- **Next safe wiring step (outside this worktree scope):** pass `anchorExists` from helpCenter, add `data-help-id` attributes and the help panel renderer in a separate UI-domain change, then run the H05 a11y/keyboard matrix and H04 surface coverage before claiming delivery.
- **No prior claims upgraded:** H04/H05 remain Incorporated/Not started in the crosswalk; this handoff adds one FIXTURE_TESTED pure-core slice only.
