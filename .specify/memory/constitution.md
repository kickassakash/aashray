# InsureHub Constitution

Version 1.1 · applies to every spec, plan and pull request in this repo.

1. **Contract first.** Every event has a zod schema in `packages/kit/src/contracts.ts`; producers validate before writing. JSON Schemas in `contracts/events/` are generated, never hand-edited. HTTP routes validate input with zod at the edge.
2. **Each service owns its data.** One SQLite database per service under `data/<service>/`. No service reads another's database; it calls the API or consumes events.
3. **Async by default.** State changes publish domain events. Synchronous calls only for reads a user is waiting on (e.g. policy reads a quote).
4. **Reliable events.** Transactional outbox for every publish; consumers are idempotent (`processed_events`) and retry 3 times before dead-lettering.
5. **Tenant isolation.** Every query that returns insurer data is scoped by the caller's tenant. The smoke test proves another insurer cannot see a claim.
6. **Privacy by design.** PII is tokenised before any model call. Model calls are logged by input hash, never raw text.
7. **AI advises, humans decide.** AI output carries a score, reasons and the model name. Only an adjuster can approve, reject or request information.
8. **Observable by default.** Correlation ID on every request and event; `/health` on every service; the bus exposes the full log and consumer offsets.
9. **Test against the spec.** Each acceptance criterion maps to a check in `scripts/smoke.ts` (or a unit test).
10. **Runs anywhere, offline.** `npm install && npm run dev` on Windows, macOS or Linux with Node 22.13+. No Docker. Production uses Azure Blob Storage and Azure AI Foundry; without Azure settings it falls back to local disk and Ollama. Every AI feature has a rule-based fallback.
