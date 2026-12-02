# Feature: Quote to policy (C1–C4, I1, A1)

**Status:** implemented · **Services:** identity, catalog, policy, payment, document, notification, ai, audit

## User stories
- **C1** As a customer I sign up or sign in. *Accept:* account in under a minute; JWT carries role and tenant.
- **C2** As a customer I compare quotes for health, motor or travel. *Accept:* every insurer with an active product returns a quote with premium (incl. 18% GST), cover, exclusions and a price breakdown; quotes are valid 15 minutes.
- **C3** As a customer I buy a policy. *Accept:* policy is PENDING_PAYMENT, becomes ACTIVE when `payment.succeeded` arrives, publishes `policy.issued`; a PDF schedule is generated.
- **C4** As a customer I see my policies. *Accept:* list shows status, cover, premium and period; I cannot see anyone else's.
- **I1** As an insurer admin I publish a new product version. *Accept:* old version archived, new quotes use the new version, sold policies keep their wording.
- **A1** As a platform admin I onboard an insurer tenant with its own admin user.

## Out of scope
Real payments, KYC, renewals, cancellations and refunds.
