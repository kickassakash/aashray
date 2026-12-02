# Aashray — an insurance marketplace demo (microservices, Azure AI Foundry, no Docker)

*Aashray* (आश्रय) means shelter. Tagline: **insurance that reads the fine print for you.**

A demo insurance marketplace for **health, term life, motor and travel** cover from three fictional insurers, with the steps a real purchase involves: KYC, proposal forms, documents, underwriting, payment, claims. It has **11 Node.js services**, an **event bus with an outbox**, **database-per-service**, documents in **Azure Blob Storage** and **AI features on Azure AI Foundry models**. Services run as plain processes, no Docker. Without Azure settings it falls back to local disk and a local Ollama.

> Synthetic data only. Not a real insurance product.

## Run it

### Azure setup

1. **Blob Storage:** create a storage account. Put its connection string in `AZURE_STORAGE_CONNECTION_STRING` in `.env` (or set `AZURE_STORAGE_ACCOUNT_URL` and use Entra ID with the *Storage Blob Data Contributor* role). The private container `AZURE_STORAGE_CONTAINER` (default `documents`) is created on first start.
2. **AI Foundry:** in your Foundry resource, deploy a chat model, a small/fast chat model, an embedding model and a vision-capable model. Set `AZURE_AI_ENDPOINT` to the resource's OpenAI-compatible v1 endpoint (`https://<resource>.services.ai.azure.com/openai/v1`), `AZURE_AI_API_KEY` (or leave empty for Entra ID), and the four `AZURE_AI_*_DEPLOYMENT` names. See `.env.example`.
3. Already have documents on local disk? Copy them to Blob Storage once with `npm run storage:migrate`.

The storage driver and LLM provider are chosen from these settings (override with `STORAGE_DRIVER` / `LLM_PROVIDER`). Changing the embedding model re-indexes policy wordings automatically on the next start. The Admin › System page shows which provider and deployments are in use.

### Local fallback (Ollama)

You need **Node.js 22.13 or newer** (current LTS recommended) and **Ollama** (optional: the app works without it, with rule-based fallbacks).

```powershell
npm install          # once
npm run check:ollama # shows which models are missing
ollama pull llama3.2:3b
ollama pull qwen2.5:1.5b
ollama pull nomic-embed-text
ollama pull qwen2.5vl:3b   # optional, for reading photos of bills
npm run dev          # starts all 11 services + the web app
```

Open **http://localhost:5173** for the public front page. Every demo account uses the password `demo1234`. The sign-in page lists them, and you can click one to sign in. Priya has already done KYC; Rahul hasn't, so you can walk through it.

To seed realistic data and verify the whole flow, run this in a second terminal while `npm run dev` is running:

```powershell
npm run smoke
```

`npm run reset` deletes all local data, so the next start begins fresh.

### Keep several small models loaded at once

The four models total about 6.5 GB (about 3.3 GB without the vision model). To let Ollama keep them all in memory instead of swapping between them, set these once and restart the Ollama app:

```powershell
setx OLLAMA_MAX_LOADED_MODELS 4
setx OLLAMA_NUM_PARALLEL 2
```

Change models in `.env` (copy `.env.example`). For example, use `qwen2.5:0.5b` as the fast model on a low-memory laptop.

## Architecture

```
Browser ──► web (Vite, :5173) ──► gateway (:8080) ──► services (127.0.0.1 only)
                                     │ JWT check, tenant headers,
                                     │ correlation ID, rate limit
   identity :4001   catalog :4002   policy :4003   payment :4004 (mock)
   claims   :4005   document :4006  notification :4007
   ai :4008 (Ollama)                audit-analytics :4009
                 │  each owns data/<service>/<service>.db (node:sqlite)
                 ▼
          bus :4000  durable event log: publish · long-poll · ack · SSE stream
```

| Pattern | Where to look |
| --- | --- |
| Database per service | `packages/kit/src/db.ts`. Each service has its own SQLite file. No service reads another's data. |
| Transactional outbox | `publish()` in `packages/kit/src/bus.ts` writes the event in the same transaction as the state change. A relay ships it to the bus. |
| Idempotent consumers, retries, dead-lettering | `subscribe()` in `packages/kit/src/bus.ts`, using the `processed_events` table. |
| Event contracts | `packages/kit/src/contracts.ts` (zod). The JSON Schemas in `contracts/events/` come from `npm run contracts`. |
| API gateway | `services/gateway`. Verifies the JWT, strips spoofed headers, forwards the caller and correlation ID. |
| CQRS read models | `services/audit`. Dashboards are projected from events. |
| Multi-tenancy | Insurers are tenants. Staff only see their own tenant's claims and policies (the smoke test checks this). |
| Saga | Quote → policy (PENDING_PAYMENT) → `payment.succeeded` → `policy.issued` → PDF + RAG index + notification. |

### AI features

Model names below are the Ollama defaults; on Azure each role uses the matching `AZURE_AI_*_DEPLOYMENT`.

| Feature | Model (Ollama default) | Fallback without a model |
| --- | --- | --- |
| **Policy finder:** natural-language search across all products (RAG) that recommends plans, with clauses and live prices | `qwen2.5:1.5b` (understanding) + `nomic-embed-text` + `llama3.2:3b` (advice) | Rules read the request; keyword retrieval; template advice |
| **Document check:** does the upload look like the ID, RC, car photo or report it claims to be? | `qwen2.5vl:3b` (photos), keywords (text files) | File-type check, clearly labelled |
| **Underwriting note** for the insurer's underwriter | rules + `qwen2.5:1.5b` | Rules only |
| Coverage assistant: answers from the customer's own policy wording and cites the clauses | `llama3.2:3b` + `nomic-embed-text` | Shows the best-matching clauses |
| Bill reading to pre-fill claims | `qwen2.5:1.5b` (text bills), `qwen2.5vl:3b` (photos) | Regex reads the total and date |
| Claim fraud/anomaly score: explainable rules plus a 2-sentence note for the adjuster | rules + `qwen2.5:1.5b` | Rules only |
| Quote explainer: compares two quotes in plain language | `llama3.2:3b` | Rules-based difference |

Guardrails: personal data (emails, phone numbers, PAN, ID numbers, names) is replaced with tokens before any prompt. Structured output is enforced with JSON Schema. Every model call is logged with latency and an input hash (Admin → System and AI). The AI never approves or rejects a claim.

## What a customer goes through (as in real life)

1. **Find a plan:** on the front page, describe what you need in plain words. The AI finder (RAG over every product's clauses) recommends plans, shows the matching clauses and live prices.
2. **KYC, once:** personal details plus one ID document (PAN, Aadhaar, passport, voter ID or licence). Only the last 4 characters of the ID number are stored. The AI checks that the upload looks like the ID type chosen; if not, a platform admin reviews it.
3. **Application (proposal):** answer the insurer's questions and upload what that kind of cover needs:
   - **Health:** health declaration (height, weight, conditions, medications); medical reports if over 45 or with a declared condition.
   - **Term life:** the same declaration, plus income proof (cover is capped at 25× income), nominee details, and medical reports above ₹1 crore.
   - **Motor:** RC / blue book, 4 photos of the car (front, back, left, right), driving licence, vehicle details and claims history.
   - **Travel:** passport, destinations, optional itinerary.
4. **Underwriting:** clean applications are accepted automatically. Anything the rules flag (BMI, declared conditions, age, cover size, car age, claims history) goes to the insurer's underwriter, who sees the declarations, documents and an AI note. They can accept (optionally adding a premium loading), ask for more information, or decline.
5. **Pay** the final premium. The policy becomes active and its PDF schedule appears in the document vault.
6. **Claims** need line-specific evidence (motor: damage photos plus a repair estimate; health: the final bill, plus a discharge summary for in-patient claims). The AI reads bills to pre-fill the claim and scores fraud risk for the adjuster.

**Document vaults:** customers see everything they uploaded or were issued, and can delete uploads that haven't been submitted yet. An insurer's staff see only documents shared with their company through an application or claim. Platform admins see everything, grouped by customer. Each document shows an in-page preview and the AI check result.

## Demo script (about 12 minutes)

1. **Front page (signed out):** type "I'm 34, married with a 3 year old in Pune. Health cover with maternity, under 40k". The finder reads the request, picks matching clauses across the insurers and ranks the plans with live prices.
2. **Sign in as Rahul** (KYC not done). Apply for a car plan. The application asks for KYC first. Use `samples/driving-licence.png` on Profile and KYC; it verifies in a few seconds.
3. **Fill in the motor application:** upload `samples/rc-blue-book.png` and the four `samples/car-*.png` photos. Watch each one get an AI check badge. Submit. It's accepted automatically, so pay.
4. **As Rahul, apply for term life** and declare diabetes. The application goes to manual underwriting.
5. **Sign in as that insurer's adjuster (Underwriting):** open the application and review the risk signals, AI note, declarations and documents. Accept with a 25% loading. Rahul gets a live notification, and the price shown to him updates.
6. **Make a motor claim** with `samples/damage-*.png` and `samples/garage-invoice.txt`. The AI reads the invoice total.
7. **Platform admin:** KYC reviews, All documents (grouped by customer, showing which insurer each is shared with), and the Event explorer for following one application across services.
8. **Show resilience:** stop the app and start only part of it with `npm run dev -- identity catalog policy payment`. Buy something, then restart everything with `npm run dev` and watch the stopped services catch up from the event log.

All sample documents are synthetic and marked SPECIMEN.

## Spec-driven development

This repo follows the GitHub Spec Kit layout. `.specify/memory/constitution.md` holds the project rules. `specs/` holds one folder per feature, each with `spec.md`, `plan.md` and `tasks.md`. To keep going with Spec Kit and your coding agent:

```powershell
uvx --from git+https://github.com/github/spec-kit.git specify init --here --ai claude
# then /speckit.specify "<next feature>" → /speckit.plan → /speckit.tasks → /speckit.implement
```

## Repo layout

```
packages/kit/         shared: db adapter, outbox/bus client, contracts, service factory, LLM client (Azure AI Foundry / Ollama), blob storage
services/<name>/      one folder and one process per service
apps/web/             React + Vite web app (customer, insurer portal, admin)
contracts/events/     generated JSON Schemas for every event
specs/                Spec Kit feature specs
samples/              synthetic bills to upload
scripts/              dev runner, smoke test, Ollama check, reset
```
