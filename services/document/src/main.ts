import { createHash } from 'node:crypto';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { z, config, createService, DocCategory, HttpError, id, openDb, openStore, publish, requireRole, startOutboxRelay, subscribe, type Caller, type EventPayload } from '@insurehub/kit';

/**
 * document: the document vault. KYC IDs, proposal documents (RC, car photos, medical reports),
 * claim evidence and generated policy schedules, stored in Azure Blob Storage
 * (or on local disk when Azure is not configured; see packages/kit/src/storage.ts).
 * Access: the owner; platform admins; insurer staff only for documents shared with their company
 * when an application or claim is submitted to them.
 */
const { app, log, start } = createService('document');
const db = await openDb('document', {
  '001_init': `
    create table documents (
      id text primary key, owner_id text not null, owner_name text not null, category text not null, filename text not null,
      mime_type text not null, size int not null, sha256 text not null, reference text, note text, path text not null,
      locked boolean not null default false, check_status text not null default 'pending', check_detected text, check_note text,
      check_confidence real, check_model text, created_at timestamptz default now()
    );
    create index documents_owner on documents(owner_id);
    create index documents_ref on documents(reference);
    create table shares (document_id text not null references documents(id), tenant_id text not null, reference text, shared_at timestamptz default now(), primary key (document_id, tenant_id));
  `,
});
startOutboxRelay(db, log);
// The `path` column holds the object key (the document id). Older rows hold a local path; the store uses its last segment.
const store = await openStore(join(config.dataDir, 'document', 'files'));
log.info('document storage ready', { driver: store.driver });

const ALLOWED = ['image/png', 'image/jpeg', 'image/webp', 'text/plain', 'application/pdf'];
const Upload = z.object({
  filename: z.string().min(1).max(200),
  mimeType: z.string().refine((m) => ALLOWED.includes(m), 'Upload a photo (PNG, JPG, WebP), a PDF or a text file'),
  contentBase64: z.string().min(1),
  category: DocCategory.exclude(['policy_schedule']),
  reference: z.string().nullable().default(null),
  note: z.string().max(200).optional(),
});

const view = (d: any) => ({
  id: d.id, ownerId: d.owner_id, ownerName: d.owner_name, category: d.category, filename: d.filename, mimeType: d.mime_type,
  size: d.size, reference: d.reference, note: d.note, locked: !!d.locked, createdAt: d.created_at,
  check: { status: d.check_status, detected: d.check_detected, note: d.check_note, confidence: d.check_confidence, model: d.check_model },
  sharedWith: d.shared_with ?? undefined,
});

app.post('/documents', async (req) => {
  const caller = requireRole(req, 'customer');
  const body = Upload.parse(req.body);
  const bytes = Buffer.from(body.contentBase64, 'base64');
  if (bytes.length > 10 * 1024 * 1024) throw new HttpError(413, 'Files must be 10 MB or smaller');
  if (bytes.length < 50) throw new HttpError(422, 'This file looks empty');
  const documentId = id('doc');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const path = documentId;
  await store.put(path, bytes, body.mimeType);
  await db.transaction(async (tx) => {
    await tx.query(
      `insert into documents (id, owner_id, owner_name, category, filename, mime_type, size, sha256, reference, note, path) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [documentId, caller.userId, caller.name, body.category, body.filename, body.mimeType, bytes.length, sha256, body.reference, body.note ?? null, path],
    );
    await publish(tx, 'document', 'document.uploaded', {
      documentId, ownerId: caller.userId, tenantId: null, category: body.category, filename: body.filename, mimeType: body.mimeType, sha256, reference: body.reference,
    }, { correlationId: req.cid });
  });
  return { documentId, filename: body.filename, size: bytes.length, category: body.category };
});

async function readable(caller: Caller | null, internal: boolean, docId: string) {
  const doc = (await db.query<any>('select * from documents where id = $1', [docId])).rows[0];
  if (!doc) return null;
  if (internal || caller?.role === 'platform_admin' || doc.owner_id === caller?.userId) return doc;
  if (caller && (caller.role === 'adjuster' || caller.role === 'insurer_admin')) {
    const s = await db.query('select 1 from shares where document_id = $1 and tenant_id = $2', [docId, caller.tenantId]);
    if (s.rows.length) return doc;
  }
  return null;
}

/** Lists the documents the caller may see. Filters: category, reference, ids, owner (admin). */
app.get('/documents', async (req) => {
  const c = requireRole(req);
  const q = req.query as { category?: string; reference?: string; ids?: string; owner?: string };
  const args = [q.category ?? null, q.reference ?? null, q.ids ? q.ids.split(',') : null];
  const filters = `($1 is null or d.category = $1) and ($2 is null or d.reference = $2 or exists (select 1 from shares s2 where s2.document_id = d.id and s2.reference = $2)) and ($3 is null or d.id in (select value from json_each($3)))`;
  let sql: string;
  if (c.role === 'customer') sql = `select d.* from documents d where d.owner_id = $4 and ${filters}`;
  else if (c.role === 'platform_admin') sql = `select d.*, (select json_group_array(tenant_id) from shares s where s.document_id = d.id) as shared_with from documents d where ($4 is null or d.owner_id = $4) and ${filters}`;
  else sql = `select d.* from documents d join shares s on s.document_id = d.id and s.tenant_id = $4 where ${filters}`;
  const owner = c.role === 'customer' ? c.userId : c.role === 'platform_admin' ? (q.owner ?? null) : c.tenantId;
  const { rows } = await db.query(`${sql} order by d.created_at desc limit 500`, [...args, owner]);
  return { documents: rows.map(view) };
});

app.get('/documents/:id', async (req) => {
  const internal = req.headers['x-internal'] === '1';
  const doc = await readable(internal ? null : requireRole(req), internal, (req.params as { id: string }).id);
  if (!doc) throw new HttpError(404, 'Document not found');
  return view(doc);
});

app.get('/documents/:id/content', async (req, reply) => {
  const internal = req.headers['x-internal'] === '1';
  const doc = await readable(internal ? null : requireRole(req), internal, (req.params as { id: string }).id);
  if (!doc) throw new HttpError(404, 'Document not found');
  reply.header('content-type', doc.mime_type);
  reply.header('content-disposition', `inline; filename="${doc.filename.replace(/"/g, '')}"`);
  reply.header('cache-control', 'private, max-age=300');
  let stream;
  try {
    stream = await store.get(doc.path);
  } catch (err) {
    log.warn('stored file missing', { documentId: doc.id, err: String(err) });
    throw new HttpError(404, 'The file for this document is missing');
  }
  return reply.send(stream);
});

/** Owners can remove an upload until it has been submitted to an insurer. */
app.delete('/documents/:id', async (req) => {
  const c = requireRole(req, 'customer');
  const doc = (await db.query<any>('select * from documents where id = $1 and owner_id = $2', [(req.params as { id: string }).id, c.userId])).rows[0];
  if (!doc) throw new HttpError(404, 'Document not found');
  if (doc.locked) throw new HttpError(409, 'This document is part of a submitted application or claim, so it can’t be deleted');
  await db.query('delete from documents where id = $1', [doc.id]);
  await store.delete(doc.path);
  return { deleted: doc.id };
});

/** Internal: policy and claims share documents with the insurer when an application or claim is submitted. */
const Share = z.object({ documentIds: z.array(z.string()), tenantId: z.string(), reference: z.string() });
app.post('/internal/share', async (req) => {
  if (req.headers['x-internal'] !== '1') throw new HttpError(403, 'Internal only');
  const b = Share.parse(req.body);
  await db.transaction(async (tx) => {
    for (const d of b.documentIds) {
      await tx.query('insert into shares (document_id, tenant_id, reference) values ($1,$2,$3) on conflict do nothing', [d, b.tenantId, b.reference]);
      await tx.query('update documents set locked = true where id = $1', [d]);
    }
  });
  return { shared: b.documentIds.length };
});

/** Renders the policy schedule PDF when a policy is issued. */
function renderSchedule(p: EventPayload<'policy.issued'>): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    const inr = (n: number) => `INR ${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
    doc.fontSize(20).fillColor('#111').text(p.insurerName);
    doc.fontSize(10).fillColor('#666').text('Issued via Aashray (demo platform: synthetic data, not a real policy)');
    doc.moveDown().fontSize(16).fillColor('#111').text(`Policy schedule: ${p.productName}`);
    doc.moveDown(0.5).fontSize(11);
    const rows: [string, string][] = [
      ['Policy number', p.policyNumber], ['Policyholder', p.customerName], ['Email', p.customerEmail],
      ['Line', p.line], ['Period', `${p.startDate} to ${p.endDate}`], ['Sum insured', inr(p.sumInsured)], ['Premium paid (incl. GST)', inr(p.premium)],
    ];
    for (const [k, v] of rows) doc.font('Helvetica-Bold').text(`${k}: `, { continued: true }).font('Helvetica').text(v);
    doc.moveDown().fontSize(9).fillColor('#333').text(p.wording, { align: 'left' });
    doc.end();
  });
}

subscribe(db, log, 'document', {
  'policy.issued': async (ev, tx) => {
    const pdf = await renderSchedule(ev.data);
    const documentId = id('doc');
    const path = documentId;
    await store.put(path, pdf, 'application/pdf');
    const sha256 = createHash('sha256').update(pdf).digest('hex');
    await tx.query(
      `insert into documents (id, owner_id, owner_name, category, filename, mime_type, size, sha256, reference, path, locked, check_status, check_note)
       values ($1,$2,$3,'policy_schedule',$4,'application/pdf',$5,$6,$7,$8,true,'verified','Issued by the insurer')`,
      [documentId, ev.data.customerId, ev.data.customerName, `${ev.data.policyNumber}.pdf`, pdf.length, sha256, ev.data.policyId, path],
    );
    await tx.query('insert into shares (document_id, tenant_id, reference) values ($1,$2,$3)', [documentId, ev.data.tenantId, ev.data.policyId]);
    await publish(tx, 'document', 'document.uploaded', {
      documentId, ownerId: ev.data.customerId, tenantId: ev.data.tenantId, category: 'policy_schedule', filename: `${ev.data.policyNumber}.pdf`,
      mimeType: 'application/pdf', sha256, reference: ev.data.policyId,
    }, { correlationId: ev.meta.correlationId, tenantId: ev.data.tenantId });
  },
  'document.checked': async (ev, tx) => {
    const d = ev.data;
    await tx.query(
      `update documents set check_status = $2, check_detected = $3, check_note = $4, check_confidence = $5, check_model = $6 where id = $1`,
      [d.documentId, d.match ? 'looks_right' : 'needs_review', d.detected, d.note, d.confidence, d.model],
    );
  },
});

await start();
