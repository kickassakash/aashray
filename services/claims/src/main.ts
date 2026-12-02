import { z, callService, CLAIM_REQUIREMENTS, createService, HttpError, money, nextVal, openDb, publish, requireRole, startOutboxRelay, subscribe, type Caller, type Tx } from '@insurehub/kit';

/**
 * claims: SUBMITTED → IN_REVIEW (after AI scoring) → APPROVED | REJECTED | INFO_REQUESTED.
 * AI only scores; a human adjuster always makes the decision (constitution rule 7).
 */
const { app, log, start } = createService('claims');
const db = await openDb('claims', {
  '001_init': `
    create table claims (
      id text primary key, number text unique not null, policy_id text not null, policy_number text not null,
      product_name text not null, insurer_name text not null, tenant_id text not null,
      customer_id text not null, customer_name text not null, line text not null,
      amount_claimed numeric not null, amount_approved numeric, incident_date date not null, description text not null,
      document_ids jsonb not null default '[]', status text not null,
      ai_score int, ai_band text, ai_reasons jsonb, ai_summary text, ai_model text,
      decided_by text, decision_note text, correlation_id text,
      created_at timestamptz default now(), updated_at timestamptz default now()
    );
    create table claim_history (id serial primary key, claim_id text not null, from_status text, to_status text not null, actor text not null, note text, at timestamptz default now());
  `,
});
startOutboxRelay(db, log);

const iso = (d: Date) => d.toISOString().slice(0, 10);
const toView = (c: any) => ({
  id: c.id, number: c.number, policyId: c.policy_id, policyNumber: c.policy_number, productName: c.product_name, insurer: c.insurer_name,
  tenantId: c.tenant_id, customerId: c.customer_id, customerName: c.customer_name, line: c.line,
  amountClaimed: Number(c.amount_claimed), amountApproved: c.amount_approved == null ? null : Number(c.amount_approved),
  incidentDate: iso(new Date(c.incident_date)), description: c.description, documentIds: c.document_ids, status: c.status,
  ai: c.ai_score == null ? null : { score: c.ai_score, band: c.ai_band, reasons: c.ai_reasons, summary: c.ai_summary, model: c.ai_model },
  decidedBy: c.decided_by, decisionNote: c.decision_note, createdAt: c.created_at, updatedAt: c.updated_at,
});

function scope(c: Caller) {
  if (c.role === 'platform_admin') return { where: 'true', args: [] as string[] };
  if (c.role === 'customer') return { where: 'customer_id = $1', args: [c.userId] };
  return { where: 'tenant_id = $1', args: [c.tenantId] };
}

async function move(tx: Tx, claim: any, to: string, actor: string, note: string | null, cid: string) {
  await tx.query('update claims set status = $2, updated_at = now() where id = $1', [claim.id, to]);
  await tx.query('insert into claim_history (claim_id, from_status, to_status, actor, note) values ($1,$2,$3,$4,$5)', [claim.id, claim.status, to, actor, note]);
  await publish(tx, 'claims', 'claim.status_changed', {
    claimId: claim.id, claimNumber: claim.number, tenantId: claim.tenant_id, customerId: claim.customer_id, from: claim.status, to,
  }, { correlationId: cid, tenantId: claim.tenant_id });
}

const NewClaim = z.object({
  policyId: z.string(),
  amountClaimed: z.number().positive(),
  incidentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().min(10, 'Please describe what happened in a sentence or two'),
  documents: z.record(z.string(), z.array(z.string())).default({}),
});
app.get('/requirements/:line', async (req) => {
  const reqs = CLAIM_REQUIREMENTS[(req.params as { line: keyof typeof CLAIM_REQUIREMENTS }).line];
  if (!reqs) throw new HttpError(404, 'Unknown line');
  return { documents: reqs };
});

app.post('/claims', async (req) => {
  const caller = requireRole(req, 'customer');
  const body = NewClaim.parse(req.body);
  const policy = await callService('policy', `/policies/${body.policyId}`, { cid: req.cid, caller });
  if (policy.status !== 'ACTIVE') throw new HttpError(409, 'Claims can only be filed on an active policy');
  if (body.incidentDate < policy.startDate || body.incidentDate > policy.endDate)
    throw new HttpError(422, `The incident date must fall within the policy period (${policy.startDate} to ${policy.endDate})`);
  const missing = CLAIM_REQUIREMENTS[policy.line as keyof typeof CLAIM_REQUIREMENTS]
    .filter((r) => (body.documents[r.key]?.length ?? 0) < r.min)
    .map((r) => `${r.label} (${r.min} needed)`);
  if (missing.length) throw new HttpError(422, `Please upload: ${missing.join('; ')}`);
  const documentIds = Object.values(body.documents).flat();

  const claimId = `clm_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const seq = await nextVal(db, 'claim', 5001);
  const number = `CL-${new Date().getFullYear()}-${seq}`;
  await db.transaction(async (tx) => {
    await tx.query(
      `insert into claims (id, number, policy_id, policy_number, product_name, insurer_name, tenant_id, customer_id, customer_name, line,
         amount_claimed, incident_date, description, document_ids, status, correlation_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'SUBMITTED',$15)`,
      [claimId, number, policy.id, policy.number, policy.productName, policy.insurer, policy.tenantId, caller.userId, caller.name, policy.line,
        money(body.amountClaimed), body.incidentDate, body.description, documentIds, req.cid],
    );
    await tx.query(`insert into claim_history (claim_id, to_status, actor) values ($1, 'SUBMITTED', $2)`, [claimId, caller.name]);
    await publish(tx, 'claims', 'claim.submitted', {
      claimId, claimNumber: number, policyId: policy.id, tenantId: policy.tenantId, customerId: caller.userId, line: policy.line,
      amountClaimed: body.amountClaimed, incidentDate: body.incidentDate, description: body.description, documentIds,
      policyStartDate: policy.startDate, sumInsured: policy.sumInsured,
    }, { correlationId: req.cid, tenantId: policy.tenantId });
  });
  if (documentIds.length) await callService('document', '/internal/share', { cid: req.cid, body: { documentIds, tenantId: policy.tenantId, reference: claimId } });
  return { claimId, number, status: 'SUBMITTED' };
});

app.get('/claims', async (req) => {
  const s = scope(requireRole(req));
  const { status } = req.query as { status?: string };
  const order = req.caller!.role === 'customer' ? 'created_at desc' : `case status when 'IN_REVIEW' then 0 when 'SUBMITTED' then 1 when 'INFO_REQUESTED' then 2 else 3 end, ai_score desc nulls last, created_at desc`;
  const { rows } = await db.query(
    `select * from claims where ${s.where} and ($${s.args.length + 1}::text is null or status = $${s.args.length + 1}) order by ${order} limit 500`,
    [...s.args, status ?? null],
  );
  return { claims: rows.map(toView) };
});

app.get('/claims/:id', async (req) => {
  const s = scope(requireRole(req));
  const { rows } = await db.query(`select * from claims where id = $${s.args.length + 1} and ${s.where}`, [...s.args, (req.params as { id: string }).id]);
  if (!rows[0]) throw new HttpError(404, 'Claim not found');
  const history = await db.query('select from_status as "from", to_status as "to", actor, note, at from claim_history where claim_id = $1 order by id', [(rows[0] as any).id]);
  return { ...toView(rows[0]), history: history.rows };
});

const Decision = z.object({
  decision: z.enum(['APPROVED', 'REJECTED', 'INFO_REQUESTED']),
  amountApproved: z.number().min(0).default(0),
  note: z.string().min(3, 'Add a short note for the customer'),
});
app.post('/claims/:id/decision', async (req) => {
  const caller = requireRole(req, 'adjuster', 'insurer_admin');
  const body = Decision.parse(req.body);
  const claim = (await db.query<any>('select * from claims where id = $1 and tenant_id = $2', [(req.params as { id: string }).id, caller.tenantId])).rows[0];
  if (!claim) throw new HttpError(404, 'Claim not found for your company');
  if (!['IN_REVIEW', 'SUBMITTED'].includes(claim.status)) throw new HttpError(409, `A claim that is ${claim.status} cannot be decided`);
  const amount = body.decision === 'APPROVED' ? Math.min(body.amountApproved || Number(claim.amount_claimed), Number(claim.amount_claimed)) : 0;
  await db.transaction(async (tx) => {
    await tx.query('update claims set amount_approved = $2, decided_by = $3, decision_note = $4 where id = $1', [claim.id, amount, caller.name, body.note]);
    await move(tx, claim, body.decision, caller.name, body.note, req.cid);
    await publish(tx, 'claims', 'claim.decided', {
      claimId: claim.id, claimNumber: claim.number, tenantId: claim.tenant_id, customerId: claim.customer_id,
      decision: body.decision, amountApproved: amount, note: body.note, decidedBy: caller.name,
    }, { correlationId: req.cid, tenantId: claim.tenant_id });
  });
  return { claimId: claim.id, status: body.decision, amountApproved: amount };
});

const Respond = z.object({ note: z.string().min(3), documentIds: z.array(z.string()).default([]) });
app.post('/claims/:id/respond', async (req) => {
  const caller = requireRole(req, 'customer');
  const body = Respond.parse(req.body);
  const claim = (await db.query<any>('select * from claims where id = $1 and customer_id = $2', [(req.params as { id: string }).id, caller.userId])).rows[0];
  if (!claim) throw new HttpError(404, 'Claim not found');
  if (claim.status !== 'INFO_REQUESTED') throw new HttpError(409, 'This claim is not waiting for information from you');
  await db.transaction(async (tx) => {
    await tx.query(`update claims set document_ids = $2 where id = $1`, [claim.id, [...claim.document_ids, ...body.documentIds]]);
    await move(tx, claim, 'IN_REVIEW', caller.name, body.note, req.cid);
  });
  if (body.documentIds.length) await callService('document', '/internal/share', { cid: req.cid, body: { documentIds: body.documentIds, tenantId: claim.tenant_id, reference: claim.id } });
  return { claimId: claim.id, status: 'IN_REVIEW' };
});

subscribe(db, log, 'claims', {
  'ai.claim_scored': async (ev, tx) => {
    const claim = (await tx.query<any>('select * from claims where id = $1', [ev.data.claimId])).rows[0];
    if (!claim) return;
    await tx.query('update claims set ai_score = $2, ai_band = $3, ai_reasons = $4, ai_summary = $5, ai_model = $6 where id = $1', [
      claim.id, ev.data.score, ev.data.band, ev.data.reasons, ev.data.summary, ev.data.model,
    ]);
    if (claim.status === 'SUBMITTED') await move(tx, claim, 'IN_REVIEW', 'AI triage', `Fraud score ${ev.data.score} (${ev.data.band})`, ev.meta.correlationId);
  },
});

await start();
