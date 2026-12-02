import { z, callService, createService, HttpError, money, nextVal, openDb, publish, REQUIREMENTS, requireRole, startOutboxRelay, subscribe, type Caller, type Line, type Tx } from '@insurehub/kit';

/**
 * policy: proposal → underwriting → payment → active policy.
 *   DRAFT ──submit──► UNDER_REVIEW ──insurer──► AWAITING_PAYMENT ──pay──► PENDING_PAYMENT ──payment.succeeded──► ACTIVE
 *     ▲                    │  (low-risk applications skip review)          │
 *     └── INFO_REQUESTED ◄─┘──► REJECTED                                    └─► PAYMENT_FAILED
 */
const { app, log, start } = createService('policy');
const db = await openDb('policy', {
  '001_init': `
    create table policies (
      id text primary key, number text unique not null, tenant_id text not null, insurer_name text not null,
      customer_id text not null, customer_name text not null, customer_email text not null,
      product_id text not null, product_name text not null, line text not null,
      base_premium numeric not null, premium numeric not null, loading_percent numeric not null default 0, sum_insured numeric not null,
      inputs jsonb not null, breakdown jsonb not null, features jsonb not null, exclusions jsonb not null, wording text not null,
      declarations jsonb not null default '{}', documents jsonb not null default '{}', signals jsonb not null default '[]',
      start_date date not null, end_date date not null, status text not null, decision_note text, decided_by text,
      payment_id text, correlation_id text, created_at timestamptz default now(), submitted_at timestamptz, issued_at timestamptz
    );
    create table policy_history (id serial primary key, policy_id text not null, from_status text, to_status text not null, actor text not null, note text, at timestamptz default now());
  `,
});
startOutboxRelay(db, log);

const iso = (d: Date) => d.toISOString().slice(0, 10);
const toView = (p: any, full = false) => ({
  id: p.id, number: p.number, tenantId: p.tenant_id, insurer: p.insurer_name, customerId: p.customer_id, customerName: p.customer_name,
  productId: p.product_id, productName: p.product_name, line: p.line as Line, basePremium: Number(p.base_premium), premium: Number(p.premium),
  loadingPercent: Number(p.loading_percent), sumInsured: Number(p.sum_insured), inputs: p.inputs, breakdown: p.breakdown,
  features: p.features, exclusions: p.exclusions, startDate: iso(new Date(p.start_date)), endDate: iso(new Date(p.end_date)),
  status: p.status, decisionNote: p.decision_note, decidedBy: p.decided_by, signals: p.signals,
  createdAt: p.created_at, submittedAt: p.submitted_at, issuedAt: p.issued_at,
  ...(full ? { wording: p.wording, declarations: p.declarations, documents: p.documents } : {}),
});

function scope(c: Caller) {
  if (c.role === 'platform_admin') return { where: 'true', args: [] as string[] };
  if (c.role === 'customer') return { where: 'customer_id = $1', args: [c.userId] };
  return { where: `tenant_id = $1 and status <> 'DRAFT'`, args: [c.tenantId] };
}
async function load(c: Caller, policyId: string) {
  const s = scope(c);
  const { rows } = await db.query<any>(`select * from policies where id = $${s.args.length + 1} and ${s.where}`, [...s.args, policyId]);
  if (!rows[0]) throw new HttpError(404, 'Policy not found');
  return rows[0];
}
async function move(tx: Tx, p: any, to: string, actor: string, note: string | null) {
  await tx.query('update policies set status = $2 where id = $1', [p.id, to]);
  await tx.query('insert into policy_history (policy_id, from_status, to_status, actor, note) values ($1,$2,$3,$4,$5)', [p.id, p.status, to, actor, note]);
}

app.get('/requirements/:line', async (req) => {
  const line = (req.params as { line: Line }).line;
  if (!REQUIREMENTS[line]) throw new HttpError(404, 'Unknown line');
  return REQUIREMENTS[line];
});

// ---- 1. Start an application from a quote
const Start = z.object({ quoteId: z.string(), startDate: z.string().optional() });
app.post('/policies', async (req) => {
  const caller = requireRole(req, 'customer');
  const { quoteId, startDate } = Start.parse(req.body);
  const quote = await callService('catalog', `/quotes/${quoteId}`, { cid: req.cid });
  const startD = startDate ? new Date(startDate) : new Date();
  const end = new Date(startD);
  if (quote.line === 'travel') end.setDate(end.getDate() + Number(quote.inputs.tripDays) - 1);
  else if (quote.line === 'life') end.setFullYear(end.getFullYear() + Number(quote.inputs.termYears)), end.setDate(end.getDate() - 1);
  else end.setFullYear(end.getFullYear() + 1), end.setDate(end.getDate() - 1);

  const policyId = `pol_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const seq = await nextVal(db, 'policy', 1001);
  const number = `AS-${quote.line.slice(0, 1).toUpperCase()}-${new Date().getFullYear()}-${seq}`;
  await db.transaction(async (tx) => {
    await tx.query(
      `insert into policies (id, number, tenant_id, insurer_name, customer_id, customer_name, customer_email, product_id, product_name, line,
         base_premium, premium, sum_insured, inputs, breakdown, features, exclusions, wording, start_date, end_date, status, correlation_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,$13,$14,$15,$16,$17,$18,$19,'DRAFT',$20)`,
      [policyId, number, quote.tenantId, quote.insurer, caller.userId, caller.name, caller.email, quote.productId, quote.productName, quote.line,
        quote.premium, quote.sumInsured, quote.inputs, quote.breakdown, quote.features, quote.exclusions, quote.wording, iso(startD), iso(end), req.cid],
    );
    await tx.query(`insert into policy_history (policy_id, to_status, actor, note) values ($1, 'DRAFT', $2, 'Application started from a quote')`, [policyId, caller.name]);
  });
  return { policyId, number, status: 'DRAFT', requirements: REQUIREMENTS[quote.line as Line] };
});

app.get('/policies', async (req) => {
  const s = scope(requireRole(req));
  const { status } = req.query as { status?: string };
  const order = req.caller!.role === 'customer' ? 'created_at desc' : `case status when 'UNDER_REVIEW' then 0 when 'INFO_REQUESTED' then 1 else 2 end, submitted_at desc, created_at desc`;
  const { rows } = await db.query(
    `select * from policies where ${s.where} and ($${s.args.length + 1} is null or status = $${s.args.length + 1}) order by ${order} limit 500`,
    [...s.args, status ?? null],
  );
  return { policies: rows.map((r) => toView(r)) };
});

app.get('/policies/:id', async (req) => {
  const p = await load(requireRole(req), (req.params as { id: string }).id);
  const history = await db.query('select from_status as "from", to_status as "to", actor, note, at from policy_history where policy_id = $1 order by id', [p.id]);
  return { ...toView(p, true), history: history.rows, requirements: REQUIREMENTS[p.line as Line] };
});

// ---- 2. Save the proposal form (declarations + document ids per requirement)
const Application = z.object({
  declarations: z.record(z.string(), z.unknown()).default({}),
  documents: z.record(z.string(), z.array(z.string())).default({}),
});
app.put('/policies/:id/application', async (req) => {
  const c = requireRole(req, 'customer');
  const body = Application.parse(req.body);
  const p = await load(c, (req.params as { id: string }).id);
  if (!['DRAFT', 'INFO_REQUESTED'].includes(p.status)) throw new HttpError(409, 'This application has been submitted and can no longer be edited');
  await db.query('update policies set declarations = $2, documents = $3 where id = $1', [p.id, body.declarations, body.documents]);
  return { saved: true };
});

/** Underwriting rules: anything they flag goes to a person at the insurer. */
function underwritingSignals(p: any, d: Record<string, any>): string[] {
  const s: string[] = [];
  const line = p.line as Line;
  const age = Number(p.inputs.age ?? p.inputs.oldestAge ?? 0);
  if (line === 'health' || line === 'life') {
    const bmi = Number(d.weightKg) / (Number(d.heightCm) / 100) ** 2;
    if (bmi > 32 || bmi < 17) s.push(`BMI ${bmi.toFixed(1)} is outside the standard range (17–32)`);
    for (const cond of (d.conditions as string[]) ?? []) s.push(`Declared condition: ${cond}`);
    if (d.hospitalisedLast3y) s.push('Hospitalised in the last 3 years');
    if (d.tobacco && !p.inputs.smoker) s.push('Declares tobacco use, but was quoted as a non-smoker');
    if (age > 55) s.push(`Age ${age} is above the automatic-acceptance limit of 55`);
  }
  if (line === 'life' && Number(p.sum_insured) > 10000000) s.push('Sum assured above ₹1 crore needs a manual review');
  if (line === 'motor') {
    const carAge = new Date().getFullYear() - Number(d.year);
    if (carAge > 10) s.push(`Car is ${carAge} years old`);
    if (Number(d.claimsLast3y) >= 2) s.push(`${d.claimsLast3y} claims in the last 3 years`);
  }
  if (line === 'travel' && ((d.conditions as string[]) ?? []).length) s.push(`Traveller conditions: ${(d.conditions as string[]).join(', ')}`);
  return s;
}

// ---- 3. Submit for underwriting
app.post('/policies/:id/submit', async (req) => {
  const c = requireRole(req, 'customer');
  const p = await load(c, (req.params as { id: string }).id);
  if (!['DRAFT', 'INFO_REQUESTED'].includes(p.status)) throw new HttpError(409, 'This application has already been submitted');
  const profile = await callService('identity', '/profile', { cid: req.cid, caller: c });
  if (profile.kyc.status !== 'VERIFIED') throw new HttpError(422, 'Verify your identity (KYC) before submitting. It takes a minute and is needed once.');

  const reqs = REQUIREMENTS[p.line as Line];
  const d = p.declarations as Record<string, any>;
  const docs = p.documents as Record<string, string[]>;
  const missing: string[] = [];
  for (const f of reqs.fields) if (f.required && (d[f.key] === undefined || d[f.key] === '' || d[f.key] === null)) missing.push(f.label);
  const age = Number(p.inputs.age ?? 0);
  const needsMedical = (p.line === 'health' || p.line === 'life') && (((d.conditions as string[]) ?? []).length > 0 || age > 45 || Number(p.sum_insured) > 10000000);
  for (const r of reqs.documents) {
    const min = r.key === 'medical' && needsMedical ? 1 : r.min;
    if ((docs[r.key]?.length ?? 0) < min) missing.push(`${r.label} (${min} needed)`);
  }
  if (p.line === 'life' && Number(p.sum_insured) > Number(d.annualIncome) * 25) missing.push('Cover above 25 times your declared income');
  if (missing.length) throw new HttpError(422, `Please complete: ${missing.join('; ')}`);

  const allDocs = Object.values(docs).flat();
  const owned = await callService('document', `/documents?ids=${allDocs.join(',')}`, { cid: req.cid, caller: c });
  if (owned.documents.length !== allDocs.length) throw new HttpError(422, 'Some documents could not be found. Upload them again.');
  await callService('document', '/internal/share', { cid: req.cid, body: { documentIds: allDocs, tenantId: p.tenant_id, reference: p.id } });

  const signals = underwritingSignals(p, d);
  const route = signals.length ? 'manual' : 'auto';
  await db.transaction(async (tx) => {
    await tx.query('update policies set signals = $2, submitted_at = now() where id = $1', [p.id, signals]);
    await move(tx, p, 'UNDER_REVIEW', c.name, route === 'auto' ? 'Submitted; no risk signals' : `Submitted; ${signals.length} item(s) for the underwriter`);
    const ctx = { correlationId: req.cid, tenantId: p.tenant_id };
    await publish(tx, 'policy', 'application.submitted', {
      policyId: p.id, number: p.number, tenantId: p.tenant_id, customerId: p.customer_id, customerName: p.customer_name, line: p.line,
      productName: p.product_name, premium: Number(p.premium), sumInsured: Number(p.sum_insured), documentIds: allDocs, declarations: d, signals, route,
    }, ctx);
    if (route === 'auto') {
      const note = 'Accepted automatically: declarations and documents are within standard limits.';
      await tx.query('update policies set decision_note = $2, decided_by = $3 where id = $1', [p.id, note, 'Automatic underwriting']);
      await move(tx, { ...p, status: 'UNDER_REVIEW' }, 'AWAITING_PAYMENT', 'Automatic underwriting', note);
      await publish(tx, 'policy', 'application.decided', {
        policyId: p.id, number: p.number, tenantId: p.tenant_id, customerId: p.customer_id, decision: 'APPROVED',
        premium: Number(p.premium), loadingPercent: 0, note, decidedBy: 'Automatic underwriting',
      }, ctx);
    }
  });
  return { policyId: p.id, status: route === 'auto' ? 'AWAITING_PAYMENT' : 'UNDER_REVIEW', signals };
});

// ---- 4. Underwriter decision (insurer staff)
const Decision = z.object({
  decision: z.enum(['APPROVED', 'REJECTED', 'INFO_REQUESTED']),
  loadingPercent: z.number().min(0).max(150).default(0),
  note: z.string().min(3, 'Add a note for the customer'),
});
app.post('/policies/:id/decision', async (req) => {
  const c = requireRole(req, 'insurer_admin', 'adjuster');
  const b = Decision.parse(req.body);
  const p = (await db.query<any>('select * from policies where id = $1 and tenant_id = $2', [(req.params as { id: string }).id, c.tenantId])).rows[0];
  if (!p) throw new HttpError(404, 'Application not found for your company');
  if (p.status !== 'UNDER_REVIEW') throw new HttpError(409, `An application that is ${p.status} cannot be decided`);
  const loading = b.decision === 'APPROVED' ? b.loadingPercent : 0;
  const premium = money(Number(p.base_premium) * (1 + loading / 100));
  const to = b.decision === 'APPROVED' ? 'AWAITING_PAYMENT' : b.decision;
  await db.transaction(async (tx) => {
    await tx.query('update policies set premium = $2, loading_percent = $3, decision_note = $4, decided_by = $5 where id = $1', [p.id, premium, loading, b.note, c.name]);
    await move(tx, p, to, c.name, loading ? `${b.note} (premium loading +${loading}%)` : b.note);
    await publish(tx, 'policy', 'application.decided', {
      policyId: p.id, number: p.number, tenantId: p.tenant_id, customerId: p.customer_id, decision: b.decision,
      premium, loadingPercent: loading, note: b.note, decidedBy: c.name,
    }, { correlationId: req.cid, tenantId: p.tenant_id });
  });
  return { policyId: p.id, status: to, premium };
});

// ---- 5. Pay the (possibly loaded) premium
app.post('/policies/:id/pay', async (req) => {
  const c = requireRole(req, 'customer');
  const p = await load(c, (req.params as { id: string }).id);
  if (!['AWAITING_PAYMENT', 'PAYMENT_FAILED'].includes(p.status)) throw new HttpError(409, 'This policy is not waiting for payment');
  const payment = await callService('payment', '/payments', {
    cid: req.cid,
    body: { reference: p.id, purpose: 'premium', amount: Number(p.premium), customerId: c.userId, tenantId: p.tenant_id },
  });
  await db.transaction(async (tx) => {
    await tx.query('update policies set payment_id = $2 where id = $1', [p.id, payment.paymentId]);
    await move(tx, p, 'PENDING_PAYMENT', c.name, null);
  });
  return { policyId: p.id, status: 'PENDING_PAYMENT', paymentId: payment.paymentId };
});

subscribe(db, log, 'policy', {
  'payment.succeeded': async (ev, tx) => {
    if (ev.data.purpose !== 'premium') return;
    const p = (await tx.query<any>(`select * from policies where id = $1 and status = 'PENDING_PAYMENT'`, [ev.data.reference])).rows[0];
    if (!p) return;
    await tx.query('update policies set issued_at = now() where id = $1', [p.id]);
    await move(tx, p, 'ACTIVE', 'Payment service', 'Premium received; policy issued');
    const v = toView(p);
    await publish(tx, 'policy', 'policy.issued', {
      policyId: v.id, policyNumber: v.number, tenantId: v.tenantId, insurerName: v.insurer,
      customerId: v.customerId, customerName: v.customerName, customerEmail: p.customer_email,
      productId: v.productId, productName: v.productName, line: v.line, premium: v.premium, sumInsured: v.sumInsured,
      startDate: v.startDate, endDate: v.endDate, wording: p.wording,
    }, { correlationId: ev.meta.correlationId, tenantId: v.tenantId });
  },
  'payment.failed': async (ev, tx) => {
    const p = (await tx.query<any>(`select * from policies where id = $1 and status = 'PENDING_PAYMENT'`, [ev.data.reference])).rows[0];
    if (p) await move(tx, p, 'PAYMENT_FAILED', 'Payment service', ev.data.reason);
  },
});

await start();
