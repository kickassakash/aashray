import { z, createService, id, money, openDb, publish, requireRole, startOutboxRelay, subscribe } from '@insurehub/kit';

/**
 * payment (mock): accepts a payment intent and "settles" it after a short delay,
 * exactly like a real gateway webhook would. Also pays out approved claims.
 * Set PAYMENT_FAIL_RATE=0.2 to watch the failure path.
 */
const { app, log, start } = createService('payment');
const db = await openDb('payment', {
  '001_init': `
    create table payments (
      id text primary key, reference text not null, purpose text not null, amount numeric not null,
      customer_id text not null, tenant_id text not null, status text not null,
      correlation_id text, created_at timestamptz default now(), settled_at timestamptz
    );
  `,
});
startOutboxRelay(db, log);
const FAIL_RATE = Number(process.env.PAYMENT_FAIL_RATE ?? 0);

function settleLater(paymentId: string, delayMs = 1500) {
  setTimeout(async () => {
    try {
      await db.transaction(async (tx) => {
        const { rows } = await tx.query<any>(`select * from payments where id = $1 and status = 'PENDING'`, [paymentId]);
        const p = rows[0];
        if (!p) return;
        const ctx = { correlationId: p.correlation_id, tenantId: p.tenant_id };
        if (Math.random() < FAIL_RATE) {
          await tx.query(`update payments set status = 'FAILED', settled_at = now() where id = $1`, [paymentId]);
          await publish(tx, 'payment', 'payment.failed', { paymentId, reference: p.reference, reason: 'Card declined (simulated)' }, ctx);
          return;
        }
        await tx.query(`update payments set status = 'SUCCEEDED', settled_at = now() where id = $1`, [paymentId]);
        await publish(tx, 'payment', 'payment.succeeded', {
          paymentId, reference: p.reference, purpose: p.purpose, amount: Number(p.amount), customerId: p.customer_id, tenantId: p.tenant_id,
        }, ctx);
      });
    } catch (err) {
      log.error('settlement failed', { paymentId, err: String(err) });
    }
  }, delayMs);
}

// Settle anything left pending by a restart.
for (const p of (await db.query<{ id: string }>(`select id from payments where status = 'PENDING'`)).rows) settleLater(p.id, 500);

const Intent = z.object({
  reference: z.string(), purpose: z.enum(['premium', 'payout']), amount: z.number().positive(),
  customerId: z.string(), tenantId: z.string(),
});
app.post('/payments', async (req) => {
  const body = Intent.parse(req.body);
  const paymentId = id('pay');
  await db.query(
    `insert into payments (id, reference, purpose, amount, customer_id, tenant_id, status, correlation_id) values ($1,$2,$3,$4,$5,$6,'PENDING',$7)`,
    [paymentId, body.reference, body.purpose, money(body.amount), body.customerId, body.tenantId, req.cid],
  );
  settleLater(paymentId);
  return { paymentId, status: 'PENDING' };
});

app.get('/payments', async (req) => {
  const c = requireRole(req);
  const where = c.role === 'platform_admin' ? 'true' : c.role === 'customer' ? 'customer_id = $1' : 'tenant_id = $1';
  const { rows } = await db.query(`select * from payments where ${where} order by created_at desc limit 200`, c.role === 'platform_admin' ? [] : [c.role === 'customer' ? c.userId : c.tenantId]);
  return { payments: rows };
});

// Approved claims are paid out automatically.
subscribe(db, log, 'payment', {
  'claim.decided': async (ev, tx) => {
    if (ev.data.decision !== 'APPROVED' || ev.data.amountApproved <= 0) return;
    const paymentId = id('pay');
    await tx.query(
      `insert into payments (id, reference, purpose, amount, customer_id, tenant_id, status, correlation_id) values ($1,$2,'payout',$3,$4,$5,'PENDING',$6)`,
      [paymentId, ev.data.claimId, ev.data.amountApproved, ev.data.customerId, ev.data.tenantId, ev.meta.correlationId],
    );
    setTimeout(() => settleLater(paymentId, 0), 100);
  },
});

await start();
