# Shall Marketplace — navigation entry decision memo (Phase 1 slice 3)

Status: DECISION NEEDED (owner DeepSeek; default proposal below). Evidence: CODE-READ shall-control-center main `2149ee09`.

## Facts
- `apps/local-runtime/src/experienceRoute.js` exports a frozen `EXPERIENCES = ['chat','code','game']`, `EXPERIENCE_META`, `EXPERIENCE_HOME_VIEW`, and is consumed throughout `sidebarModel.js` (1412 lines) and the experience routing/normalize code (EXPERIENCES iterated in ~6 places) plus tests that assume exactly 3.
- The marketplace API exists behind `SHALL_MARKETPLACE=1` (slice 2, 2149ee09): GET /api/v1/marketplace/assets, GET /:id, POST /, POST /:id/status.
- No marketplace UI exists yet.

## Options
A. **4th experience `marketplace`** (Chat | Code | Game Studio | Marketplace). Clean IA match with the directive §9 (integrate in navigation). Cost: touch EXPERIENCES/EXPERIENCE_META/EXPERIENCE_HOME_VIEW + every iteration/test that assumes 3; the sidebar model handles arbitrary experiences in most loops but tests fix the count; route normalise/validate must accept it. Flag-gated: only when SHALL_MARKETPLACE=1.
B. **A view inside an existing experience** (e.g. Code → view `marketplace`). Smaller: view whitelist only. But weakens discovery and mixes marketplace with engineering views; less aligned with the directive.

## Recommendation
**A**: add `marketplace` as a 4th experience, behind the existing SHALL_MARKETPLACE flag; update `EXPERIENCES`, `EXPERIENCE_META` (label Marketplace, description from the directive), `EXPERIENCE_HOME_VIEW`, and fix the count assertions in tests to be derived from EXPERIENCES.length (not hard-coded 3). Keep `SHALL_MARKETPLACE=0` default so existing behaviour is unchanged. Then slice 4: the marketplace screen (list/filter/detail) calling the slice-2 API.

## Open (founder): default visibility policy, auto-approval threshold, which project may publish to the shared scope (identical to the Phase 0 doc).
