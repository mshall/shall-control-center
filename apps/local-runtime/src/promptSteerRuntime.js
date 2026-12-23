// V10 R05 SW-583 — composition helper for the owner-only prompt Steer backend.
//
// app.js constructs this once (keeping its validated 16,276-line budget) and
// passes the service to promptQueueRoutes: POST /api/v1/prompts/:id/steer.
//
// The dispatchBlockers callback is a READ-ONLY probe of the existing
// stop-control admission ledger. Its answer is reported in the Steer response;
// it never clears, replaces or bypasses a Stop barrier. Steering records
// durable guidance for the next admitted claim and never touches status,
// lease_owner, cancel_requested or scheduler fields. No scheduler.kick()/claim
// happens here.
import { createPromptSteerService } from '../../../packages/shall-product/src/promptSteer.js';

export function createV7PromptSteerRuntime({
  db, stopControl, ownerUserId, isInstanceOwner, now, recordStep,
} = {}) {
  return createPromptSteerService({
    db,
    ownerUserId,
    isInstanceOwner,
    now: () => new Date(typeof now === 'function' ? now() : now).toISOString(),
    recordStep,
    dispatchBlockers: (row) => {
      const decision = stopControl.admitClaim({ scope: stopControl.scopeForPromptRun(row) });
      return decision.admitted ? [] : [{
        code: decision.code ?? 'stop/claim-revoked',
        message: decision.reason ?? 'dispatch is blocked',
        barrierIds: decision.barrierIds ?? [],
        barrierKind: decision.barrierKind ?? null,
      }];
    },
  });
}
