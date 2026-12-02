import { z, callService, createService, HttpError, llm, openDb, publish, requireRole, startOutboxRelay, subscribe, type Caller, type DocCategory, type EventPayload } from '@insurehub/kit';
import { checkDocument, CHECKABLE } from './check.ts';
import { recommend } from './finder.ts';
import { extractDocument, type Extraction } from './extract.ts';
import { logCall, scrub, tryChat } from './llm.ts';
import { scoreClaim } from './score.ts';

/**
 * ai: four features on Azure AI Foundry models (or local Ollama), selected by LLM_PROVIDER.
 *  1. Coverage assistant  — RAG over the customer's own policy wording (local embeddings), streamed answer with cited clauses
 *  2. Bill extraction     — vision/text model → JSON Schema, with a rules fallback
 *  3. Claim fraud score   — explainable rules + small-model note; never auto-decides
 *  4. Quote explainer     — plain-language comparison of two quotes
 * Slow model work runs in a background job loop, never inside a consumer's DB transaction.
 */
const { app, log, start } = createService('ai');
const db = await openDb('ai', {
  '001_init': `
    create table policy_index (
      policy_id text primary key, tenant_id text not null, customer_id text not null, customer_name text not null,
      payload jsonb not null, status text not null default 'pending', model text, indexed_at timestamptz
    );
    create table chunks (
      id serial primary key, policy_id text not null, heading text not null, content text not null, embedding text
    );
    create index chunks_policy on chunks(policy_id);
    create table documents (
      document_id text primary key, owner_id text not null, mime_type text not null, sha256 text not null, kind text not null,
      status text not null default 'pending', extraction jsonb, created_at timestamptz default now()
    );
    create table claims (
      claim_id text primary key, payload jsonb not null, cid text not null, status text not null default 'pending',
      created_at timestamptz default now(), result jsonb
    );
    create table claim_documents (claim_id text not null, document_id text not null, primary key (claim_id, document_id));
    create table ai_calls (id serial primary key, feature text not null, model text not null, input_hash text not null, output jsonb, ms int, ok boolean, created_at timestamptz default now());
  `,
  '002_finder_checks_underwriting': `
    alter table documents add column category text not null default 'other';
    alter table documents add column check_status text not null default 'skip';
    alter table documents add column check_result jsonb;
    create table products (
      product_id text primary key, product_key text, tenant_id text not null, insurer text, line text not null, name text not null,
      features jsonb not null default '[]', exclusions jsonb not null default '[]', status text not null default 'pending', indexed_at timestamptz
    );
    create table product_chunks (id serial primary key, product_id text not null, heading text not null, content text not null, embedding text);
    create index product_chunks_product on product_chunks(product_id);
    create table applications (policy_id text primary key, tenant_id text not null, payload jsonb not null, cid text not null, status text not null default 'pending', result jsonb, created_at timestamptz default now());
  `,
});
startOutboxRelay(db, log);

// Switching LLM provider or embedding model makes stored vectors incomparable: re-index everything once.
await db.query('create table if not exists meta (key text primary key, value text not null)');
{
  const embedKey = `${llm.name}:${llm.model.embed}`;
  const prev = (await db.query<{ value: string }>(`select value from meta where key = 'embed_model'`)).rows[0]?.value;
  if (prev !== embedKey) {
    if (prev) {
      await db.query(`update policy_index set status = 'pending' where status = 'done'`);
      await db.query(`update products set status = 'pending' where status = 'active'`);
      log.info('embedding model changed, re-indexing policies and products', { from: prev, to: embedKey });
    }
    await db.query(`insert into meta (key, value) values ('embed_model', $1) on conflict (key) do update set value = excluded.value`, [embedKey]);
  }
}
log.info('LLM provider', { provider: llm.name, endpoint: llm.endpoint, models: llm.model });

// ---- Consumers only record work; the job loop below does it.
subscribe(db, log, 'ai', {
  'policy.issued': async (ev, tx) => {
    const p = ev.data;
    await tx.query('insert into policy_index (policy_id, tenant_id, customer_id, customer_name, payload) values ($1,$2,$3,$4,$5) on conflict do nothing',
      [p.policyId, p.tenantId, p.customerId, p.customerName, p]);
  },
  'document.uploaded': async (ev, tx) => {
    const d = ev.data;
    const bill = d.category === 'claim_evidence' || d.category === 'repair_estimate';
    await tx.query(`insert into documents (document_id, owner_id, mime_type, sha256, kind, status, category, check_status) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`,
      [d.documentId, d.ownerId, d.mimeType, d.sha256, d.category, bill ? 'pending' : 'skipped', d.category, CHECKABLE.includes(d.category) ? 'pending' : 'skip']);
  },
  'product.published': async (ev, tx) => {
    await tx.query(`insert into products (product_id, tenant_id, line, name) values ($1,$2,$3,$4) on conflict do nothing`, [ev.data.productId, ev.data.tenantId, ev.data.line, ev.data.name]);
  },
  'application.submitted': async (ev, tx) => {
    await tx.query('insert into applications (policy_id, tenant_id, payload, cid) values ($1,$2,$3,$4) on conflict do nothing', [ev.data.policyId, ev.data.tenantId, ev.data, ev.meta.correlationId]);
  },
  'claim.submitted': async (ev, tx) => {
    await tx.query('insert into claims (claim_id, payload, cid) values ($1,$2,$3) on conflict do nothing', [ev.data.claimId, ev.data, ev.meta.correlationId]);
    for (const docId of ev.data.documentIds) await tx.query('insert into claim_documents values ($1,$2) on conflict do nothing', [ev.data.claimId, docId]);
  },
});

// ---- RAG indexing
function chunk(p: EventPayload<'policy.issued'>) {
  const sections = p.wording.split(/\n\s*\n/).filter((s) => /^SECTION/.test(s.trim()));
  const schedule = `SCHEDULE\nPolicy ${p.policyNumber} (${p.productName}, ${p.insurerName}). Line: ${p.line}. Sum insured: INR ${p.sumInsured.toLocaleString('en-IN')}. Period: ${p.startDate} to ${p.endDate}. Premium paid: INR ${p.premium.toLocaleString('en-IN')}.`;
  return [schedule, ...sections].map((s) => ({ heading: s.split('\n')[0].trim(), content: s.trim() }));
}

async function indexPolicy(row: { policy_id: string; payload: EventPayload<'policy.issued'> }) {
  const parts = chunk(row.payload);
  let vectors: number[][] | null = null;
  const t = Date.now();
  if (await llm.has(llm.model.embed)) {
    try {
      vectors = await llm.embed(parts.map((p) => p.content), 'document');
      await logCall(db, 'embed-policy', llm.model.embed, row.policy_id, { chunks: parts.length }, Date.now() - t, true);
    } catch (err) {
      log.warn('embedding failed, using keyword search for this policy', { err: String(err) });
    }
  }
  await db.transaction(async (tx) => {
    await tx.query('delete from chunks where policy_id = $1', [row.policy_id]);
    for (const [i, p] of parts.entries()) {
      await tx.query('insert into chunks (policy_id, heading, content, embedding) values ($1,$2,$3,$4)', [
        row.policy_id, p.heading, p.content, vectors ? vectors[i] : null,
      ]);
    }
    await tx.query(`update policy_index set status = 'done', model = $2, indexed_at = now() where policy_id = $1`, [row.policy_id, vectors ? llm.model.embed : 'keywords']);
  });
  log.info('indexed policy wording', { policyId: row.policy_id, chunks: parts.length, mode: vectors ? 'vector' : 'keywords' });
}

/** Cosine similarity in JS: a policy has ~6 chunks, so no vector index is needed. */
const cosine = (a: number[], b: number[]) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
};

async function retrieve(policyId: string, question: string, k = 3) {
  const { rows: all } = await db.query<{ heading: string; content: string; embedding: number[] | null }>(
    'select heading, content, embedding from chunks where policy_id = $1 order by id', [policyId]);
  if (!all.length) return [];
  if (all[0].embedding && (await llm.has(llm.model.embed))) {
    try {
      const [q] = await llm.embed([question], 'query');
      // Vectors from a different embedding model can't be compared: use keywords until re-indexed.
      if (q.length === all[0].embedding.length) return all
        .map((c) => ({ heading: c.heading, content: c.content, distance: 1 - cosine(q, c.embedding!) }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, k);
    } catch { /* fall through to keywords */ }
  }
  const words = question.toLowerCase().match(/[a-z]{3,}/g) ?? [];
  return all
    .map((c) => ({ heading: c.heading, content: c.content, distance: 1 - words.filter((w) => c.content.toLowerCase().includes(w)).length / Math.max(1, words.length) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, k);
}

// ---- Job loop: one job at a time keeps the model backend responsive.
/** Indexes a product's cover, exclusions and waiting periods for the policy finder. */
async function indexProduct(productId: string) {
  const p = await callService('catalog', `/products/${productId}`);
  const parts = [
    { heading: 'Summary', content: `${p.name} by ${p.insurer}: ${p.line} insurance.` },
    ...p.features.map((f: string) => ({ heading: 'Covered', content: `Covered: ${f}` })),
    ...p.exclusions.map((f: string) => ({ heading: 'Not covered', content: `Not covered: ${f}` })),
    ...p.waitingPeriods.map((f: string) => ({ heading: 'Waiting period', content: `Waiting period: ${f}` })),
  ];
  let vectors: number[][] | null = null;
  if (await llm.has(llm.model.embed)) {
    try { vectors = await llm.embed(parts.map((x) => x.content), 'document'); } catch { vectors = null; }
  }
  await db.transaction(async (tx) => {
    // A new version replaces the old one in the index.
    const old = (await tx.query<{ product_id: string }>(`select product_id from products where product_key = $1 and product_id <> $2`, [p.productKey, productId])).rows;
    for (const o of old) {
      await tx.query('delete from product_chunks where product_id = $1', [o.product_id]);
      await tx.query(`update products set status = 'archived' where product_id = $1`, [o.product_id]);
    }
    await tx.query('delete from product_chunks where product_id = $1', [productId]);
    for (const [i, x] of parts.entries()) await tx.query('insert into product_chunks (product_id, heading, content, embedding) values ($1,$2,$3,$4)', [productId, x.heading, x.content, vectors ? vectors[i] : null]);
    await tx.query(`update products set product_key = $2, insurer = $3, features = $4, exclusions = $5, status = $6, indexed_at = now() where product_id = $1`,
      [productId, p.productKey, p.insurer, p.features, p.exclusions, p.status === 'active' ? 'active' : 'archived']);
  });
  log.info('indexed product for the finder', { productId, chunks: parts.length, mode: vectors ? 'vector' : 'keywords' });
}

async function work() {
  const prod = (await db.query<any>(`select product_id from products where status = 'pending' limit 1`)).rows[0];
  if (prod) {
    try { await indexProduct(prod.product_id); } catch (err) {
      log.warn('product index failed, will retry', { err: String(err) });
      return false;
    }
    return true;
  }

  const chk = (await db.query<any>(`select * from documents where check_status = 'pending' order by created_at limit 1`)).rows[0];
  if (chk) {
    let r;
    try { r = await checkDocument(db, chk.document_id, chk.category as DocCategory, chk.mime_type); } catch (err) {
      r = { detected: 'other', match: false, confidence: 0, note: `Could not read the file: ${String(err).slice(0, 60)}`, model: 'error' };
    }
    await db.transaction(async (tx) => {
      await tx.query(`update documents set check_status = 'done', check_result = $2 where document_id = $1`, [chk.document_id, r]);
      await publish(tx, 'ai', 'document.checked', { documentId: chk.document_id, ownerId: chk.owner_id, category: chk.category as DocCategory, ...r });
    });
    log.info('document checked', { documentId: chk.document_id, detected: r.detected, match: r.match, model: r.model });
    return true;
  }

  const appl = (await db.query<any>(`select * from applications where status = 'pending' order by created_at limit 1`)).rows[0];
  if (appl) {
    const a = appl.payload as EventPayload<'application.submitted'>;
    const { rows: docs } = await db.query<any>(`select document_id, category, check_status, check_result from documents where document_id in (select value from json_each($1))`, [a.documentIds]);
    const docIssues = docs.filter((d) => d.check_result && !d.check_result.match).map((d) => `${d.category.replace(/_/g, ' ')} looks like ${d.check_result.detected.replace(/_/g, ' ')}`);
    let summary = a.signals.length || docIssues.length
      ? `${[...a.signals, ...docIssues].join('. ')}.`
      : 'Declarations and documents are within standard limits.';
    let model = 'rules';
    if (await llm.has(llm.model.fast)) {
      const { text } = scrub(JSON.stringify({ line: a.line, sumInsured: a.sumInsured, premium: a.premium, declarations: a.declarations, signals: a.signals, documentIssues: docIssues }), [a.customerName]);
      const out = await tryChat(db, 'underwriting-note', llm.model.fast, [
        { role: 'system', content: 'You write a 3-sentence note for an insurance underwriter in India. Summarise the risk factors and which documents to look at closely. Be factual; do not decide.' },
        { role: 'user', content: text },
      ]);
      if (out) { summary = out.trim(); model = `rules + ${llm.model.fast}`; }
    }
    await db.query(`update applications set status = 'done', result = $2 where policy_id = $1`, [appl.policy_id, { summary, model, docIssues }]);
    log.info('application summarised', { policyId: appl.policy_id, cid: appl.cid });
    return true;
  }

  const pol = (await db.query<any>(`select * from policy_index where status = 'pending' limit 1`)).rows[0];
  if (pol) return indexPolicy(pol).then(() => true);

  const doc = (await db.query<any>(`select * from documents where status = 'pending' order by created_at limit 1`)).rows[0];
  if (doc) {
    await runExtraction(doc.document_id, doc.mime_type);
    return true;
  }

  const claim = (await db.query<any>(
    `select c.* from claims c where c.status = 'pending' and (
       c.created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 seconds') or not exists (
         select 1 from claim_documents cd left join documents d on d.document_id = cd.document_id
         where cd.claim_id = c.claim_id and (d.status is null or d.status = 'pending')))
     order by c.created_at limit 1`)).rows[0];
  if (claim) {
    const payload = claim.payload as EventPayload<'claim.submitted'>;
    const { rows: docs } = await db.query<any>(
      `select d.document_id, d.extraction, d.sha256 from claim_documents cd join documents d on d.document_id = cd.document_id where cd.claim_id = $1`, [claim.claim_id]);
    const { rows: dupes } = await db.query<{ documentId: string; otherClaimId: string }>(
      `select d.document_id as "documentId", json_extract(c2.payload, '$.claimNumber') as "otherClaimId"
       from claim_documents cd join documents d on d.document_id = cd.document_id
       join documents d2 on d2.sha256 = d.sha256 join claim_documents cd2 on cd2.document_id = d2.document_id
       join claims c2 on c2.claim_id = cd2.claim_id
       where cd.claim_id = $1 and cd2.claim_id <> $1 and c2.created_at <= $2`, [claim.claim_id, claim.created_at]);
    const extractions = docs.filter((d) => d.extraction).map((d) => ({ documentId: d.document_id, ...(d.extraction as Extraction) }));
    const result = await scoreClaim(db, payload, extractions, dupes);
    await db.transaction(async (tx) => {
      await tx.query(`update claims set status = 'done', result = $2 where claim_id = $1`, [claim.claim_id, result]);
      await publish(tx, 'ai', 'ai.claim_scored', { claimId: claim.claim_id, tenantId: payload.tenantId, ...result }, { correlationId: claim.cid, tenantId: payload.tenantId });
    });
    log.info('claim scored', { claimId: claim.claim_id, score: result.score, cid: claim.cid });
    return true;
  }
  return false;
}

async function runExtraction(documentId: string, mimeType: string) {
  let ex: Extraction;
  try {
    ex = await extractDocument(db, documentId, mimeType);
  } catch (err) {
    ex = { fields: {}, confidence: 0, model: `error: ${String(err).slice(0, 80)}` };
  }
  await db.transaction(async (tx) => {
    const r = await tx.query(`update documents set status = 'done', extraction = $2 where document_id = $1 and status <> 'done'`, [documentId, ex]);
    if (r.affectedRows) await publish(tx, 'ai', 'document.extracted', { documentId, fields: ex.fields, confidence: ex.confidence, model: ex.model });
  });
  log.info('document extracted', { documentId, model: ex.model, total: ex.fields.totalAmount });
  return ex;
}

(async function loop() {
  for (;;) {
    let busy = false;
    try {
      busy = await work();
    } catch (err) {
      log.error('job failed', { err: String(err) });
    }
    await new Promise((r) => setTimeout(r, busy ? 50 : 1000));
  }
})();

// ---- API
async function ownedPolicy(caller: Caller, policyId: string) {
  const row = (await db.query<any>('select * from policy_index where policy_id = $1', [policyId])).rows[0];
  if (!row) throw new HttpError(404, 'This policy is not indexed yet. Try again in a few seconds.');
  const ok = caller.role === 'platform_admin' || row.customer_id === caller.userId || ((caller.role === 'adjuster' || caller.role === 'insurer_admin') && row.tenant_id === caller.tenantId);
  if (!ok) throw new HttpError(404, 'Policy not found');
  return row;
}

app.get('/status', async () => {
  const models = await llm.models();
  const want = { chatModel: llm.model.chat, fastModel: llm.model.fast, embedModel: llm.model.embed, visionModel: llm.model.vision };
  const has = (m: string) => !!m && !!models && (models.includes(m) || models.includes(`${m}:latest`));
  return {
    provider: { name: llm.name, label: llm.label, url: llm.endpoint, running: !!models },
    // Kept for older clients.
    ollama: { url: llm.endpoint, running: !!models },
    models: [
      { role: 'chat', name: want.chatModel, installed: has(want.chatModel), usedFor: 'Coverage assistant, quote explainer' },
      { role: 'fast', name: want.fastModel, installed: has(want.fastModel), usedFor: 'Bill extraction (text), adjuster notes' },
      { role: 'embed', name: want.embedModel, installed: has(want.embedModel), usedFor: 'Policy wording search (RAG)' },
      { role: 'vision', name: want.visionModel, installed: has(want.visionModel), usedFor: 'Reading photos of bills' },
    ],
  };
});

/** Streams NDJSON: {type:'sources'} first, then {type:'token'} chunks, then {type:'done'}. */
const Ask = z.object({ policyId: z.string(), question: z.string().min(3).max(500) });
app.post('/assistant/ask', async (req, reply) => {
  const caller = requireRole(req);
  const { policyId, question } = Ask.parse(req.body);
  const policy = await ownedPolicy(caller, policyId);
  const sources = await retrieve(policyId, question);
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' });
  const send = (o: unknown) => reply.raw.write(JSON.stringify(o) + '\n');
  send({ type: 'sources', sources: sources.map((s) => ({ heading: s.heading, content: s.content, score: Number((1 - s.distance).toFixed(3)) })) });

  const model = llm.model.chat;
  if (!(await llm.has(model))) {
    send({ type: 'token', text: `The AI model (${model}) is not available, so here are the clauses from your policy that best match your question.` });
    send({ type: 'done', model: 'none' });
    return reply.raw.end();
  }
  const { text: safeQ, restore } = scrub(question, [policy.customer_name]);
  const context = sources.map((s, i) => `[${i + 1}] ${s.content}`).join('\n\n');
  const t = Date.now();
  let answer = '';
  try {
    for await (const piece of llm.chatStream(model, [
      { role: 'system', content: 'You answer questions about ONE insurance policy using ONLY the numbered clauses provided. Cite clauses like [1] or [2]. If the clauses do not answer the question, say "I\'m not sure from your policy wording; please contact support." Keep answers under 120 words. This is a demo with synthetic terms.' },
      { role: 'user', content: `Clauses:\n${context}\n\nQuestion: ${safeQ}` },
    ])) {
      answer += piece;
      send({ type: 'token', text: restore(piece) });
    }
    await logCall(db, 'assistant', model, safeQ, answer, Date.now() - t, true);
  } catch (err) {
    send({ type: 'token', text: `\n\n(The model stopped: ${String(err).slice(0, 120)})` });
    await logCall(db, 'assistant', model, safeQ, { error: String(err) }, Date.now() - t, false);
  }
  send({ type: 'done', model });
  reply.raw.end();
});

/** Synchronous extraction so the claim form can pre-fill the amount and date. */
app.post('/extract', async (req) => {
  const caller = requireRole(req, 'customer');
  const { documentId } = z.object({ documentId: z.string() }).parse(req.body);
  // The document.uploaded event may still be in flight: wait briefly for it.
  let doc: any;
  for (let i = 0; i < 20 && !doc; i++) {
    doc = (await db.query<any>('select * from documents where document_id = $1', [documentId])).rows[0];
    if (!doc) await new Promise((r) => setTimeout(r, 250));
  }
  if (!doc || doc.owner_id !== caller.userId) throw new HttpError(404, 'Document not found');
  if (doc.status === 'done') return doc.extraction;
  return runExtraction(documentId, doc.mime_type);
});

const Explain = z.object({
  quotes: z.array(z.object({
    insurer: z.string(), productName: z.string(), premium: z.number(), sumInsured: z.number(),
    features: z.array(z.string()), exclusions: z.array(z.string()),
  })).min(2).max(3),
});
app.post('/quotes/explain', async (req, reply) => {
  const { quotes } = Explain.parse(req.body);
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' });
  const send = (o: unknown) => reply.raw.write(JSON.stringify(o) + '\n');
  const model = llm.model.chat;
  if (!(await llm.has(model))) {
    const [a, b] = quotes;
    const onlyA = a.features.filter((f) => !b.features.includes(f));
    const onlyB = b.features.filter((f) => !a.features.includes(f));
    send({ type: 'token', text: `${a.insurer} costs INR ${Math.round(Math.abs(a.premium - b.premium)).toLocaleString('en-IN')} ${a.premium < b.premium ? 'less' : 'more'} than ${b.insurer}. Only ${a.insurer}: ${onlyA.join('; ') || 'nothing extra'}. Only ${b.insurer}: ${onlyB.join('; ') || 'nothing extra'}. (Rules-based comparison: the AI model is not available.)` });
    send({ type: 'done', model: 'rules' });
    return reply.raw.end();
  }
  const t = Date.now();
  let text = '';
  try {
    for await (const piece of llm.chatStream(model, [
      { role: 'system', content: 'Compare insurance quotes for a customer in plain language. Use only the data given. Explain the price difference and the 2-3 cover differences that matter most. Under 120 words. No recommendation of which to buy.' },
      { role: 'user', content: JSON.stringify(quotes) },
    ])) {
      text += piece;
      send({ type: 'token', text: piece });
    }
    await logCall(db, 'quote-explainer', model, JSON.stringify(quotes), text, Date.now() - t, true);
  } catch (err) {
    send({ type: 'token', text: `(The model stopped: ${String(err).slice(0, 120)})` });
  }
  send({ type: 'done', model });
  reply.raw.end();
});

app.get('/claims/:id/analysis', async (req) => {
  const caller = requireRole(req, 'adjuster', 'insurer_admin', 'platform_admin');
  const id = (req.params as { id: string }).id;
  const claim = (await db.query<any>('select * from claims where claim_id = $1', [id])).rows[0];
  if (!claim || (caller.role !== 'platform_admin' && claim.payload.tenantId !== caller.tenantId)) throw new HttpError(404, 'No analysis for this claim yet');
  const { rows: docs } = await db.query(
    `select d.document_id as "documentId", d.mime_type as "mimeType", d.status, d.extraction from claim_documents cd join documents d on d.document_id = cd.document_id where cd.claim_id = $1`, [id]);
  return { claimId: id, status: claim.status, result: claim.result, documents: docs };
});

/** Public: natural-language policy search. Streams NDJSON: needs → results → tokens → done. */
const Finder = z.object({ query: z.string().min(8, 'Describe what you need in a sentence').max(600) });
app.post('/finder', async (req, reply) => {
  const { query } = Finder.parse(req.body);
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' });
  const send = (o: unknown) => reply.raw.write(JSON.stringify(o) + '\n');
  try {
    await recommend(db, query, send, req.cid);
  } catch (err) {
    send({ type: 'error', message: String(err).slice(0, 200) });
  }
  reply.raw.end();
});

app.get('/applications/:id/analysis', async (req) => {
  const c = requireRole(req, 'adjuster', 'insurer_admin', 'platform_admin');
  const a = (await db.query<any>('select * from applications where policy_id = $1', [(req.params as { id: string }).id])).rows[0];
  if (!a || (c.role !== 'platform_admin' && a.tenant_id !== c.tenantId)) throw new HttpError(404, 'No analysis yet');
  const { rows: docs } = await db.query<any>(`select document_id as "documentId", category, check_status as "checkStatus", check_result as "check" from documents where document_id in (select value from json_each($1))`, [a.payload.documentIds]);
  return { status: a.status, signals: a.payload.signals, route: a.payload.route, result: a.result, documents: docs };
});

app.get('/log', async (req) => {
  requireRole(req, 'platform_admin');
  const { rows } = await db.query('select id, feature, model, input_hash as "inputHash", ms, ok, output, created_at as "createdAt" from ai_calls order by id desc limit 100');
  return { calls: rows };
});

await start();
