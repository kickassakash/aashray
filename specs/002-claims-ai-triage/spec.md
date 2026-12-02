# Feature: Claims with AI triage (C5, C6, I2)

**Status:** implemented · **Services:** claims, document, ai, notification, payment, audit

## User stories
- **C5** As a customer I file a claim with bills. *Accept:* uploaded bills are read by AI to pre-fill amount and date; the incident date must fall inside the policy period; claim starts SUBMITTED.
- **C6** As a customer I track my claim. *Accept:* timeline of every status change; live notification on each decision.
- **I2** As an adjuster I review a queue ordered by AI risk. *Accept:* each claim shows score 0–100, band, reasons, the fields read from bills, and the model used; only a human records APPROVED, REJECTED or INFO_REQUESTED; approval triggers a payout.

## Risk signals (rules, each adds points)
Incident within 30 days of policy start (+25) · claim > 80% of sum insured (+20) · no documents (+15) · same bill already used on an earlier claim (+35) · claimed > 110% of bill total (+30) · bill unreadable (+5) · bill dated before incident (+10). Bands: < 30 low, < 60 medium, otherwise high.
