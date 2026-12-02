# Feature: Coverage assistant and quote explainer (C7)

**Status:** implemented · **Service:** ai

- **C7** As a customer I ask "Am I covered for X?" *Accept:* the answer uses only my policy's wording, cites clause numbers, streams as it is written, and says "I'm not sure" when the wording does not answer. Without a local model, the best-matching clauses are shown instead.
- Quote explainer: tick two quotes, get a plain-language comparison using only the quote data; no buying recommendation.

## Guardrails
PII tokenised before prompts; retrieval scoped to one policy the caller owns; every call logged with model, latency and input hash.
