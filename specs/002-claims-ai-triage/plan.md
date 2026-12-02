# Plan: Claims with AI triage
- Consumers only record work; a single job loop in ai runs model calls outside DB transactions (local models take seconds).
- Scoring waits until every attached bill is read, or 90 s, whichever comes first.
- `ai.claim_scored` moves the claim SUBMITTED → IN_REVIEW. Decisions publish `claim.decided`; payment consumes approvals and pays out.
