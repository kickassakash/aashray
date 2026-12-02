import { EventEmitter } from 'node:events';
import { createService, id, openDb, requireRole, subscribe, type Tx } from '@insurehub/kit';

/**
 * notification: turns domain events into in-app notifications (pushed live over SSE)
 * and emails. Emails are stored in a local "dev inbox" instead of being sent (Mailpit's role).
 */
const { app, log, start } = createService('notification');
const db = await openDb('notification', {
  '001_init': `
    create table directory (user_id text primary key, tenant_id text not null, role text not null, email text not null, name text not null);
    create table notifications (id text primary key, user_id text not null, title text not null, body text not null, link text, read boolean default false, created_at timestamptz default now());
    create index notifications_user on notifications(user_id, created_at desc);
    create table emails (id text primary key, to_email text not null, subject text not null, body text not null, created_at timestamptz default now());
  `,
});

const live = new EventEmitter();
live.setMaxListeners(500);
const inr = (n: number) => `INR ${Number(n).toLocaleString('en-IN')}`;

async function notify(tx: Tx, userId: string, title: string, body: string, link?: string, email = true) {
  const n = { id: id('ntf'), userId, title, body, link: link ?? null, read: false, createdAt: new Date().toISOString() };
  await tx.query('insert into notifications (id, user_id, title, body, link) values ($1,$2,$3,$4,$5)', [n.id, userId, title, body, n.link]);
  if (email) {
    const u = (await tx.query<{ email: string; name: string }>('select email, name from directory where user_id = $1', [userId])).rows[0];
    if (u) await tx.query('insert into emails (id, to_email, subject, body) values ($1,$2,$3,$4)', [id('eml'), u.email, title, `Hi ${u.name},\n\n${body}\n\n— InsureHub`]);
  }
  setImmediate(() => live.emit(userId, n)); // after commit, close enough for a demo
}

async function staffOf(tx: Tx, tenantId: string) {
  return (await tx.query<{ user_id: string }>(`select user_id from directory where tenant_id = $1 and role in ('adjuster', 'insurer_admin')`, [tenantId])).rows.map((r) => r.user_id);
}

subscribe(db, log, 'notification', {
  'user.registered': async (ev, tx) => {
    const d = ev.data;
    await tx.query('insert into directory values ($1,$2,$3,$4,$5) on conflict (user_id) do nothing', [d.userId, d.tenantId, d.role, d.email, d.name]);
    if (d.role === 'customer') await notify(tx, d.userId, 'Welcome to InsureHub', 'Compare health, motor and travel cover from three insurers in one place.', '/quotes');
  },
  'policy.issued': async (ev, tx) => {
    const p = ev.data;
    await notify(tx, p.customerId, `Your policy ${p.policyNumber} is active`, `${p.productName} by ${p.insurerName} covers you from ${p.startDate} to ${p.endDate}. Premium paid: ${inr(p.premium)}.`, `/policies/${p.policyId}`);
  },
  'claim.submitted': async (ev, tx) => {
    const c = ev.data;
    await notify(tx, c.customerId, `Claim ${c.claimNumber} received`, `We received your claim for ${inr(c.amountClaimed)}. AI triage is checking your documents now.`, `/claims/${c.claimId}`);
    for (const staff of await staffOf(tx, c.tenantId)) await notify(tx, staff, `New claim ${c.claimNumber}`, `${inr(c.amountClaimed)} on a ${c.line} policy is waiting for triage.`, `/portal/claims/${c.claimId}`, false);
  },
  'claim.status_changed': async (ev, tx) => {
    const c = ev.data;
    if (c.to === 'IN_REVIEW') await notify(tx, c.customerId, `Claim ${c.claimNumber} is in review`, 'An adjuster will look at it shortly.', `/claims/${c.claimId}`, false);
  },
  'claim.decided': async (ev, tx) => {
    const c = ev.data;
    const text = {
      APPROVED: `Good news: ${inr(c.amountApproved)} was approved. The payout is on its way. Note from ${c.decidedBy}: ${c.note}`,
      REJECTED: `Your claim was not approved. Note from ${c.decidedBy}: ${c.note}`,
      INFO_REQUESTED: `The adjuster needs more information: ${c.note}`,
    }[c.decision];
    await notify(tx, c.customerId, `Claim ${c.claimNumber}: ${c.decision.replace('_', ' ').toLowerCase()}`, text, `/claims/${c.claimId}`);
  },
  'kyc.decided': async (ev, tx) => {
    const ok = ev.data.status === 'VERIFIED';
    await notify(tx, ev.data.userId, ok ? 'Your identity is verified' : 'We could not verify your ID', ok ? 'KYC is done. You can now submit applications with any insurer on Aashray.' : `Reason: ${ev.data.note}. Upload a clearer copy from your profile.`, '/profile');
  },
  'document.checked': async (ev, tx) => {
    if (ev.data.match || ev.data.category === 'policy_schedule') return;
    await notify(tx, ev.data.ownerId, 'Please check an uploaded document', `A file you uploaded as ${ev.data.category.replace(/_/g, ' ')} looks like ${ev.data.detected.replace(/_/g, ' ')}. ${ev.data.note}`, '/documents', false);
  },
  'application.submitted': async (ev, tx) => {
    const a = ev.data;
    await notify(tx, a.customerId, `Application ${a.number} submitted`, a.route === 'auto' ? 'Your details are within standard limits, so no manual review is needed.' : `${a.signals.length} item(s) will be checked by the insurer’s underwriter, usually within a day.`, `/policies/${a.policyId}`, false);
    if (a.route === 'manual') for (const staff of await staffOf(tx, a.tenantId)) await notify(tx, staff, `New ${a.line} application ${a.number}`, `${a.customerName}: ${a.signals[0]}`, `/portal/applications/${a.policyId}`, false);
  },
  'application.decided': async (ev, tx) => {
    const a = ev.data;
    const text = {
      APPROVED: `Approved${a.loadingPercent ? ` with a ${a.loadingPercent}% premium loading` : ''}. Pay ${inr(a.premium)} to start your cover. ${a.note}`,
      REJECTED: `The insurer declined this application. ${a.note}`,
      INFO_REQUESTED: `The underwriter needs more from you: ${a.note}`,
    }[a.decision];
    await notify(tx, a.customerId, `Application ${a.number}: ${a.decision === 'INFO_REQUESTED' ? 'more information needed' : a.decision.toLowerCase()}`, text, `/policies/${a.policyId}`);
  },
  'payment.succeeded': async (ev, tx) => {
    if (ev.data.purpose === 'payout') await notify(tx, ev.data.customerId, 'Claim payout sent', `${inr(ev.data.amount)} has been paid to your account (simulated).`, '/claims');
  },
});

app.get('/notifications', async (req) => {
  const c = requireRole(req);
  const { rows } = await db.query('select id, title, body, link, read, created_at as "createdAt" from notifications where user_id = $1 order by created_at desc limit 50', [c.userId]);
  const list = rows.map((r: any) => ({ ...r, read: !!r.read }));
  return { notifications: list, unread: list.filter((r) => !r.read).length };
});

app.post('/notifications/read-all', async (req) => {
  const c = requireRole(req);
  await db.query('update notifications set read = true where user_id = $1', [c.userId]);
  return { ok: true };
});

app.get('/emails', async (req) => {
  const c = requireRole(req);
  const { rows } = c.role === 'platform_admin'
    ? await db.query('select * from emails order by created_at desc limit 100')
    : await db.query('select * from emails where to_email = $1 order by created_at desc limit 100', [c.email]);
  return { emails: rows };
});

// Live push to the browser (EventSource via the gateway with ?token=).
app.get('/live', (req, reply) => {
  const c = requireRole(req);
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  reply.raw.write(': connected\n\n');
  const send = (n: unknown) => reply.raw.write(`data: ${JSON.stringify(n)}\n\n`);
  const ping = setInterval(() => reply.raw.write(': ping\n\n'), 15000);
  live.on(c.userId, send);
  req.raw.on('close', () => {
    clearInterval(ping);
    live.off(c.userId, send);
  });
});

await start();
