# AWS Account Eligibility & Pre-Deployment Cost Assessment (spec §31)

**Date:** 2026-11-26 · **Prepared by:** Shall Control Center agent · **Result: DO NOT DEPLOY AUTOMATICALLY** — explicit owner approval required; private-network relay (already delivered) remains the default.

## 1. Authenticated account
- Account: `990597228737` · Principal: `arn:aws:iam::990597228737:user/kiorly_clinics` (IAM user, 1 user / 1 group, MFA enabled).
- Default region: `eu-central-1`. Access key has **no valid EC2 rights in `me-central-1`** (AuthFailure) — credentials are region/service-scoped by practice.

## 2. Account plan
- **Basic support plan** (verified: `aws support describe-severity-levels` → `SubscriptionRequiredException`).

## 3–6. Free-tier eligibility, allowances, credits, expiration
- **Not machine-verifiable at $0.** Cost Explorer (`aws ce`) charges **$0.01 per API request**, which violates the authorized $0 policy; billing console access was not attempted from the agent.
- **Account creation date is not exposed via IAM/account APIs available to this principal**, so 12-month introductory free-tier eligibility is **unknown** (spec §31: "Do not assume my AWS account qualifies for introductory offers").

## 7. Existing account-wide consumption (verified via free APIs, eu-central-1)
| Resource | Detail | Cost relevance |
|---|---|---|
| RDS | `kiorly-clinics-management-postgres…` — **db.t4g.micro, PostgreSQL, Multi-AZ=true**, 20 GiB | RDS free tier covers **Single-AZ only**; Multi-AZ db.t4g.micro ≈ **$25–30/month** if outside credits |
| Lambda ×6 | kiorly-clinics CDK/AppRunner helper functions (128 MB–3 GB) | Within permanent free allowances at typical helper invocation volumes |
| EC2 | 0 instances in eu-central-1 / us-east-1 / eu-west-1 | EC2 750 h/mo free-tier allowance (if still eligible) is **not currently consumed** |
| Lightsail | 0 instances | — |
| Budgets | **None configured** | No spend guardrail exists — see §32 recommendation |

**Conclusion: this is a shared production account** actively used by the `kiorly-clinics` project. Available free-tier headroom is shared and partially consumed; per §31, allowances must not be assumed to belong to Shall Control Center.

## 8. Regional pricing (eu-central-1, on-demand Linux, public pricing 2026)
- t3.micro: $0.0108/h → **$7.88/mo** if not free-tier eligible; t4g.micro $0.0084/h → $6.13/mo.
- EBS 8 GiB gp3: ~$0.77/mo. Elastic IP attached to running instance: free; idle/unattached: $3.65/mo.
- Data transfer out: first 100 GB/mo free (aggregate, all services, shared with kiorly-clinics).

## 9. Estimated Shall Control Center incremental usage (relay architecture)
- 1× t3.micro 24/7 + 8 GiB EBS + <5 GB/mo egress → **$0 if EC2 free-tier eligible; ≈ $8.65/mo otherwise.**

## 10. Worst-case exposure if allowances are exceeded
- Steady state ≈ $8.65/mo. Abuse scenario (relay credential leak → egress flood): bounded by the 100 GB free tier, then $0.09/GB → e.g. 500 GB ≈ $36. **No budget alarm exists today to catch this** (§32 gap).

## 11. Security / abuse exposure
- The relay is internet-facing by design; device-signature auth (shall-remote, Ed25519) limits compute abuse, but egress remains metered. Existing kiorly RDS is Multi-AZ, indicating this account tolerates nonzero spend — but that tolerance belongs to a different project and cannot be assumed for this one.

## 12. Alternatives compared
| Option | Monthly cost | Verdict |
|---|---|---|
| **Private networking relay (Tailscale + apps/remote-relay, Mode B)** — already built & e2e-verified | **$0.00** | ✅ **Default. Delivered.** |
| AWS EC2 relay (Mode C) | $0–8.65 + abuse tail | Only with explicit owner approval + budget alarm first |
| Fly.io / Oracle free VM relay | $0 (always-free tiers) | Future option; third-party dependency |

## 13. Decision
Per §31 ("If the expected architecture cannot reasonably remain within the authorized $0 policy, do not deploy it automatically — use the private networking alternative"):

1. **AWS relay is NOT deployed.** Terraform definitions are prepared at `infrastructure/aws/relay/` with `deploy = false` default; applying them requires the owner to (a) create a $5 budget alarm (§32), (b) confirm free-tier eligibility in the billing console, (c) give explicit approval.
2. Remote access requirement is satisfied at $0 by the delivered private-network relay (`apps/remote-relay`, verified e2e 2026-11-26).
