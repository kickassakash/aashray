# Plan: Quote to policy

- catalog prices with transparent factors (`services/catalog/src/pricing.ts`) and caches quotes in memory for 15 min.
- policy → payment is a synchronous call (customer is waiting); settlement is async (`payment.succeeded`), mirroring a real gateway webhook.
- Saga: `payment.succeeded` → policy ACTIVE + `policy.issued` → document renders PDF, ai indexes wording, notification informs customer, audit projects facts.
- Failure path: `PAYMENT_FAIL_RATE=0.2` makes payment publish `payment.failed` → policy PAYMENT_FAILED.
