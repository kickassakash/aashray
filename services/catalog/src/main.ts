import { z, createService, HttpError, id, Line, openDb, publish, requireRole, startOutboxRelay, subscribe, type Tx } from '@insurehub/kit';
import { price, PricingError, QuoteInputs } from './pricing.ts';
import { seedProductsFor, wordingFor, type ProductSpec } from './products.ts';

/** catalog: insurers' products (versioned), pricing rules and quotes. */
const { app, log, start } = createService('catalog');
const db = await openDb('catalog', {
  '001_init': `
    create table insurers (tenant_id text primary key, name text not null);
    create table products (
      id text primary key, product_key text not null, tenant_id text not null references insurers(tenant_id),
      line text not null, name text not null, version int not null, status text not null,
      spec jsonb not null, wording text not null, created_at timestamptz default now()
    );
    create index products_active on products(line) where status = 'active';
  `,
});
startOutboxRelay(db, log);

type ProductRow = { id: string; product_key: string; tenant_id: string; line: Line; name: string; version: number; status: string; spec: ProductSpec; wording: string; insurer: string };

async function insertProduct(tx: Tx, tenantId: string, insurer: string, spec: ProductSpec, key = id('pk'), version = 1) {
  const productId = id('prd');
  await tx.query(
    `insert into products (id, product_key, tenant_id, line, name, version, status, spec, wording) values ($1,$2,$3,$4,$5,$6,'active',$7,$8)`,
    [productId, key, tenantId, spec.line, spec.name, version, spec, wordingFor(spec, insurer)],
  );
  await publish(tx, 'catalog', 'product.published', { productId, tenantId, line: spec.line, name: spec.name, version }, { tenantId });
  return productId;
}

// Insurers arrive as events from identity; seeded insurers get a starter product per line.
subscribe(db, log, 'catalog', {
  'tenant.created': async (ev, tx) => {
    if (ev.data.kind !== 'insurer') return;
    await tx.query('insert into insurers values ($1, $2) on conflict do nothing', [ev.data.tenantId, ev.data.name]);
    for (const spec of seedProductsFor(ev.data.tenantId) ?? []) await insertProduct(tx, ev.data.tenantId, ev.data.name, spec);
  },
});

const PRODUCT_SQL = `select p.*, i.name as insurer from products p join insurers i on i.tenant_id = p.tenant_id`;
const view = (p: ProductRow) => ({
  id: p.id, productKey: p.product_key, tenantId: p.tenant_id, insurer: p.insurer, line: p.line, name: p.name,
  version: p.version, status: p.status, features: p.spec.features, exclusions: p.spec.exclusions,
  waitingPeriods: p.spec.waitingPeriods, baseRate: p.spec.baseRate, sumInsuredOptions: p.spec.sumInsuredOptions,
});

app.get('/products', async (req) => {
  const { line } = req.query as { line?: string };
  const { rows } = await db.query<ProductRow>(`${PRODUCT_SQL} where p.status = 'active' and ($1::text is null or p.line = $1) order by p.line, i.name`, [line ?? null]);
  return { products: rows.map(view) };
});

app.get('/products/:id', async (req) => {
  const { rows } = await db.query<ProductRow>(`${PRODUCT_SQL} where p.id = $1`, [(req.params as { id: string }).id]);
  if (!rows[0]) throw new HttpError(404, 'Product not found');
  return { ...view(rows[0]), wording: rows[0].wording };
});

// ---- Quotes: priced live, cached for 15 minutes (the in-process stand-in for Redis).
interface Quote {
  quoteId: string; productId: string; productName: string; tenantId: string; insurer: string; line: Line;
  inputs: unknown; premium: number; basePremium: number; gst: number; sumInsured: number;
  breakdown: { factor: string; value: string }[]; features: string[]; exclusions: string[]; validUntil: string;
}
const quoteCache = new Map<string, Quote>();
setInterval(() => {
  const now = Date.now();
  for (const [k, q] of quoteCache) if (Date.parse(q.validUntil) < now) quoteCache.delete(k);
}, 60_000);

const QuoteReq = z.object({ line: Line, inputs: z.record(z.string(), z.unknown()) });
app.post('/quotes', async (req) => {
  const { line, inputs } = QuoteReq.parse(req.body);
  const parsed = QuoteInputs[line].parse(inputs);
  const { rows } = await db.query<ProductRow>(`${PRODUCT_SQL} where p.status = 'active' and p.line = $1`, [line]);
  const validUntil = new Date(Date.now() + 15 * 60_000).toISOString();
  const quotes = rows.map((p) => {
    let priced;
    try {
      priced = price(line, parsed, p.spec.baseRate);
    } catch (e) {
      if (e instanceof PricingError) throw new HttpError(422, e.message);
      throw e;
    }
    const q: Quote = {
      quoteId: id('qte'), productId: p.id, productName: p.name, tenantId: p.tenant_id, insurer: p.insurer, line,
      inputs: parsed, ...priced, features: p.spec.features, exclusions: p.spec.exclusions, validUntil,
    };
    quoteCache.set(q.quoteId, q);
    return q;
  });
  quotes.sort((a, b) => a.premium - b.premium);
  return { line, inputs: parsed, quotes };
});

app.get('/quotes/:id', async (req) => {
  const q = quoteCache.get((req.params as { id: string }).id);
  if (!q) throw new HttpError(410, 'This quote has expired. Please get a fresh quote.');
  const wording = (await db.query<{ wording: string }>('select wording from products where id = $1', [q.productId])).rows[0]?.wording;
  return { ...q, wording };
});

// ---- Insurer admin: publish a new version of one of their products.
app.get('/my/products', async (req) => {
  const caller = requireRole(req, 'insurer_admin', 'adjuster');
  const { rows } = await db.query<ProductRow>(`${PRODUCT_SQL} where p.tenant_id = $1 order by p.line, p.version desc`, [caller.tenantId]);
  return { products: rows.map(view) };
});

const NewVersion = z.object({
  baseRate: z.number().min(0.5).max(2).optional(),
  features: z.array(z.string().min(3)).optional(),
  exclusions: z.array(z.string().min(3)).optional(),
});
app.post('/my/products/:id/versions', async (req) => {
  const caller = requireRole(req, 'insurer_admin');
  const changes = NewVersion.parse(req.body);
  const { rows } = await db.query<ProductRow>(`${PRODUCT_SQL} where p.id = $1 and p.tenant_id = $2`, [(req.params as { id: string }).id, caller.tenantId]);
  const current = rows[0];
  if (!current) throw new HttpError(404, 'Product not found for your company');
  if (current.status !== 'active') throw new HttpError(409, 'Only the active version can be changed');
  const spec: ProductSpec = { ...current.spec, ...changes };
  const productId = await db.transaction(async (tx) => {
    await tx.query(`update products set status = 'archived' where id = $1`, [current.id]);
    return insertProduct(tx, caller.tenantId, current.insurer, spec, current.product_key, current.version + 1);
  });
  return { productId, version: current.version + 1 };
});

await start();
