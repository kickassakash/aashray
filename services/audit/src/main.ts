import { createService, EVENT_TYPES, openDb, requireRole, subscribe, type EventType, type Tx } from '@insurehub/kit';

/**
 * audit-analytics: consumes every event.
 *  - audit log: who/what/when for every state change, per tenant
 *  - read models (CQRS): policy and claim facts that power the dashboards
 */
const { app, log, start } = createService('audit');
const db = await openDb('audit', {
  '001_init': `
    create table audit_log (
      event_id uuid primary key, type text not null, source text not null, tenant_id text, correlation_id text,
      subject text, summary text not null, data jsonb not null, occurred_at timestamptz not null
    );
    create index audit_tenant on audit_log(tenant_id, occurred_at desc);
    create table policy_facts (policy_id text primary key, tenant_id text not null, insurer text not null, line text not null, premium numeric not null, issued_at timestamptz not null);
    create table claim_facts (
      claim_id text primary key, tenant_id text not null, line text not null, amount_claimed numeric not null,
      status text not null, score int, amount_approved numeric, submitted_at timestamptz not null, decided_at timestamptz
    );
    create table tenants (tenant_id text primary key, name text not null, kind text not null);
  `,
  '002_applications': `
    create table application_facts (policy_id text primary key, tenant_id text not null, line text not null, route text not null, status text not null, submitted_at text not null, decided_at text);
  `,
});

const inr = (n: number) => `INR ${Number(n).toLocaleString('en-IN')}`;
const summaries: Partial<Record<EventType, (d: any) => [string | null, string]>> = {
  'tenant.created': (d) => [d.tenantId, `Tenant ${d.name} (${d.kind}) created`],
  'user.registered': (d) => [d.userId, `${d.role} account for ${d.email}`],
  'product.published': (d) => [d.productId, `${d.name} v${d.version} published`],
  'payment.succeeded': (d) => [d.paymentId, `${d.purpose} of ${inr(d.amount)} settled for ${d.reference}`],
  'payment.failed': (d) => [d.paymentId, `Payment for ${d.reference} failed: ${d.reason}`],
  'policy.issued': (d) => [d.policyId, `Policy ${d.policyNumber} issued: ${d.productName}, premium ${inr(d.premium)}`],
  'claim.submitted': (d) => [d.claimId, `Claim ${d.claimNumber} submitted for ${inr(d.amountClaimed)}`],
  'claim.status_changed': (d) => [d.claimId, `Claim ${d.claimNumber}: ${d.from} → ${d.to}`],
  'claim.decided': (d) => [d.claimId, `Claim ${d.claimNumber} ${d.decision} by ${d.decidedBy} (${inr(d.amountApproved)})`],
  'document.uploaded': (d) => [d.documentId, `${d.category.replace(/_/g, ' ')} ${d.filename} stored`],
  'document.checked': (d) => [d.documentId, `${d.category.replace(/_/g, ' ')} checked by ${d.model}: looks like ${d.detected.replace(/_/g, ' ')}${d.match ? '' : ' (needs review)'}`],
  'kyc.submitted': (d) => [d.userId, `KYC submitted with ${d.idType}`],
  'kyc.decided': (d) => [d.userId, `KYC ${d.status.toLowerCase()} by ${d.decidedBy}`],
  'application.submitted': (d) => [d.policyId, `Application ${d.number} submitted (${d.route === 'auto' ? 'auto-underwriting' : `${d.signals.length} signal(s), manual review`})`],
  'application.decided': (d) => [d.policyId, `Application ${d.number} ${d.decision} by ${d.decidedBy}${d.loadingPercent ? ` with +${d.loadingPercent}% loading` : ''}`],
  'document.extracted': (d) => [d.documentId, `Bill read by ${d.model} (confidence ${d.confidence})`],
  'ai.claim_scored': (d) => [d.claimId, `AI risk score ${d.score} (${d.band})`],
};

async function project(type: EventType, d: any, occurredAt: string, tx: Tx) {
  if (type === 'tenant.created') await tx.query('insert into tenants values ($1,$2,$3) on conflict do nothing', [d.tenantId, d.name, d.kind]);
  if (type === 'policy.issued')
    await tx.query('insert into policy_facts values ($1,$2,$3,$4,$5,$6) on conflict do nothing', [d.policyId, d.tenantId, d.insurerName, d.line, d.premium, occurredAt]);
  if (type === 'claim.submitted')
    await tx.query(`insert into claim_facts (claim_id, tenant_id, line, amount_claimed, status, submitted_at) values ($1,$2,$3,$4,'SUBMITTED',$5) on conflict do nothing`, [d.claimId, d.tenantId, d.line, d.amountClaimed, occurredAt]);
  if (type === 'claim.status_changed') await tx.query('update claim_facts set status = $2 where claim_id = $1', [d.claimId, d.to]);
  if (type === 'ai.claim_scored') await tx.query('update claim_facts set score = $2 where claim_id = $1', [d.claimId, d.score]);
  if (type === 'application.submitted')
    await tx.query(`insert into application_facts values ($1,$2,$3,$4,'UNDER_REVIEW',$5,null) on conflict do nothing`, [d.policyId, d.tenantId, d.line, d.route, occurredAt]);
  if (type === 'application.decided') await tx.query('update application_facts set status = $2, decided_at = $3 where policy_id = $1', [d.policyId, d.decision, occurredAt]);
  if (type === 'claim.decided') await tx.query('update claim_facts set status = $2, amount_approved = $3, decided_at = $4 where claim_id = $1', [d.claimId, d.decision, d.amountApproved, occurredAt]);
}

subscribe(db, log, 'audit', Object.fromEntries(EVENT_TYPES.map((type) => [type, async (ev: any, tx: Tx) => {
  const [subject, summary] = summaries[type as EventType]?.(ev.data) ?? [null, type];
  await tx.query('insert into audit_log values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict do nothing', [
    ev.meta.eventId, type, ev.meta.source, ev.meta.tenantId ?? ev.data.tenantId ?? null, ev.meta.correlationId, subject, summary, ev.data, ev.meta.occurredAt,
  ]);
  await project(type as EventType, ev.data, ev.meta.occurredAt, tx);
}])));

app.get('/audit', async (req) => {
  const c = requireRole(req, 'platform_admin', 'insurer_admin');
  const q = req.query as { type?: string; correlationId?: string; limit?: string };
  const { rows } = await db.query(
    `select event_id as "eventId", type, source, tenant_id as "tenantId", correlation_id as "correlationId", subject, summary, occurred_at as "occurredAt"
     from audit_log where ($1::text is null or tenant_id = $1) and ($2::text is null or type = $2) and ($3::text is null or correlation_id = $3)
     order by occurred_at desc limit $4`,
    [c.role === 'platform_admin' ? null : c.tenantId, q.type ?? null, q.correlationId ?? null, Number(q.limit ?? 200)],
  );
  return { entries: rows };
});

app.get('/dashboards', async (req) => {
  const c = requireRole(req, 'platform_admin', 'insurer_admin', 'adjuster');
  const tenant = c.role === 'platform_admin' ? null : c.tenantId;
  const one = async (sql: string) => (await db.query<any>(sql, [tenant])).rows;
  const [kpi] = await one(`select
      (select count(*)::int from policy_facts where $1::text is null or tenant_id = $1) as "policiesSold",
      (select coalesce(sum(premium), 0)::float from policy_facts where $1::text is null or tenant_id = $1) as "premium",
      (select count(*)::int from claim_facts where ($1::text is null or tenant_id = $1) and status in ('SUBMITTED','IN_REVIEW','INFO_REQUESTED')) as "openClaims",
      (select coalesce(sum(amount_approved), 0)::float from claim_facts where ($1::text is null or tenant_id = $1) and status = 'APPROVED') as "paidOut",
      (select count(*)::int from claim_facts where ($1::text is null or tenant_id = $1) and score >= 60) as "highRiskClaims",
      (select count(*)::int from application_facts where ($1::text is null or tenant_id = $1) and status = 'UNDER_REVIEW') as "applicationsPending",
      (select count(*)::int from application_facts where ($1::text is null or tenant_id = $1) and route = 'auto') as "autoApproved",
      (select count(*)::int from application_facts where ($1::text is null or tenant_id = $1)) as "applications"`);
  const byLine = await one(`select l.line,
      (select count(*)::int from policy_facts p where p.line = l.line and ($1::text is null or p.tenant_id = $1)) as policies,
      (select coalesce(sum(premium),0)::float from policy_facts p where p.line = l.line and ($1::text is null or p.tenant_id = $1)) as premium,
      (select count(*)::int from claim_facts c where c.line = l.line and ($1::text is null or c.tenant_id = $1)) as claims
    from (select 'health' as line union all select 'motor' union all select 'travel' union all select 'life') as l`);
  const byInsurer = await one(`select t.name as insurer, count(p.policy_id)::int as policies, coalesce(sum(p.premium),0)::float as premium
    from tenants t left join policy_facts p on p.tenant_id = t.tenant_id where t.kind = 'insurer' and ($1::text is null or t.tenant_id = $1) group by t.name order by premium desc`);
  const claimsByStatus = await one(`select status, count(*)::int as count from claim_facts where $1::text is null or tenant_id = $1 group by status order by status`);
  const lossRatio = kpi.premium > 0 ? Number((kpi.paidOut / kpi.premium).toFixed(3)) : 0;
  return { scope: tenant ?? 'all tenants', kpi: { ...kpi, lossRatio }, byLine, byInsurer, claimsByStatus };
});

await start();
