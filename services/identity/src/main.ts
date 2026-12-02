import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { z, createService, HttpError, id, KYC_ID_TYPES, openDb, publish, requireRole, signToken, startOutboxRelay, subscribe, type Caller, type Role, type Tx } from '@insurehub/kit';

/** identity: users, roles, tenants. Issues the JWT the gateway verifies. */
const { app, log, start } = createService('identity');
const db = await openDb('identity', {
  '001_init': `
    create table tenants (id text primary key, name text not null, kind text not null, brand_color text, created_at timestamptz default now());
    create table users (
      id text primary key, tenant_id text not null references tenants(id), email text unique not null,
      name text not null, role text not null, password_hash text not null, created_at timestamptz default now()
    );
  `,
  '002_profile_kyc': `
    create table profiles (
      user_id text primary key references users(id), phone text, dob text, gender text, address text, city text, pincode text,
      id_type text, id_last4 text, kyc_status text not null default 'NOT_STARTED', kyc_document_ids jsonb not null default '[]',
      kyc_note text, kyc_checks jsonb not null default '{}', kyc_submitted_at timestamptz, kyc_decided_at timestamptz, updated_at timestamptz default now()
    );
  `,
});
startOutboxRelay(db, log);

const hash = (pw: string) => {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(pw, salt, 32).toString('hex')}`;
};
const check = (pw: string, stored: string) => {
  const [salt, h] = stored.split(':');
  return timingSafeEqual(Buffer.from(h, 'hex'), scryptSync(pw, salt, 32));
};

type UserRow = { id: string; tenant_id: string; email: string; name: string; role: Role; password_hash: string };
const toCaller = (u: UserRow): Caller => ({ userId: u.id, role: u.role, tenantId: u.tenant_id, name: u.name, email: u.email });

async function createTenant(tx: Tx, t: { id: string; name: string; kind: 'insurer' | 'platform'; color: string }) {
  await tx.query('insert into tenants (id, name, kind, brand_color) values ($1, $2, $3, $4)', [t.id, t.name, t.kind, t.color]);
  await publish(tx, 'identity', 'tenant.created', { tenantId: t.id, name: t.name, kind: t.kind }, { tenantId: t.id });
}
async function createUser(tx: Tx, u: { tenantId: string; email: string; name: string; role: Role; password: string }) {
  const userId = id('usr');
  await tx.query('insert into users (id, tenant_id, email, name, role, password_hash) values ($1, $2, $3, $4, $5, $6)', [
    userId, u.tenantId, u.email.toLowerCase(), u.name, u.role, hash(u.password),
  ]);
  await publish(tx, 'identity', 'user.registered', { userId, tenantId: u.tenantId, role: u.role, email: u.email, name: u.name }, { tenantId: u.tenantId });
  return userId;
}

// ---- Seed: one platform tenant, three fictional insurers, demo users (password: demo1234)
const DEMO_PASSWORD = 'demo1234';
const INSURERS = [
  { id: 'ten_suraksha', name: 'Suraksha General', color: '#2563eb', slug: 'suraksha' },
  { id: 'ten_nirbhay', name: 'Nirbhay Insurance', color: '#059669', slug: 'nirbhay' },
  { id: 'ten_kavach', name: 'Kavach Assurance', color: '#d97706', slug: 'kavach' },
];
const seeded = await db.query('select 1 from tenants limit 1');
if (!seeded.rows.length) {
  await db.transaction(async (tx) => {
    await createTenant(tx, { id: 'ten_platform', name: 'InsureHub', kind: 'platform', color: '#4f46e5' });
    await createUser(tx, { tenantId: 'ten_platform', email: 'admin@insurehub.demo', name: 'Platform Admin', role: 'platform_admin', password: DEMO_PASSWORD });
    await createUser(tx, { tenantId: 'ten_platform', email: 'priya@example.com', name: 'Priya Sharma', role: 'customer', password: DEMO_PASSWORD });
    await createUser(tx, { tenantId: 'ten_platform', email: 'rahul@example.com', name: 'Rahul Verma', role: 'customer', password: DEMO_PASSWORD });
    for (const ins of INSURERS) {
      await createTenant(tx, { id: ins.id, name: ins.name, kind: 'insurer', color: ins.color });
      await createUser(tx, { tenantId: ins.id, email: `admin@${ins.slug}.demo`, name: `${ins.name} Admin`, role: 'insurer_admin', password: DEMO_PASSWORD });
      await createUser(tx, { tenantId: ins.id, email: `claims@${ins.slug}.demo`, name: `${ins.name} Adjuster`, role: 'adjuster', password: DEMO_PASSWORD });
    }
  });
  log.info('seeded platform, 3 insurers and demo users (password demo1234)');
}
// Demo customers: Priya has finished KYC already; Rahul has not started, to show the flow.
const seededProfiles = await db.query('select 1 from profiles limit 1');
if (!seededProfiles.rows.length) {
  const users = (await db.query<{ id: string; email: string }>(`select id, email from users where role = 'customer'`)).rows;
  for (const u of users) {
    const priya = u.email === 'priya@example.com';
    await db.query(
      `insert into profiles (user_id, phone, dob, gender, address, city, pincode, id_type, id_last4, kyc_status, kyc_note, kyc_decided_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      priya
        ? [u.id, '98200 00000', '1992-04-18', 'Female', '14 Lake View Road, Kothrud', 'Pune', '411038', 'PAN', '4F2K', 'VERIFIED', 'Seeded demo customer', new Date().toISOString()]
        : [u.id, '98100 00000', '1987-09-02', 'Male', '22 MG Road', 'Bengaluru', '560001', null, null, 'NOT_STARTED', null, null],
    );
  }
}

// ---- API
const Login = z.object({ email: z.string().email(), password: z.string().min(1) });
app.post('/login', async (req) => {
  const { email, password } = Login.parse(req.body);
  const { rows } = await db.query<UserRow>('select * from users where email = $1', [email.toLowerCase()]);
  const user = rows[0];
  if (!user || !check(password, user.password_hash)) throw new HttpError(401, 'Wrong email or password');
  const caller = toCaller(user);
  const tenant = (await db.query<{ name: string; brand_color: string }>('select name, brand_color from tenants where id = $1', [user.tenant_id])).rows[0];
  return { token: await signToken(caller), user: { ...caller, tenantName: tenant.name, brandColor: tenant.brand_color } };
});

const Register = z.object({ name: z.string().min(2), email: z.string().email(), password: z.string().min(6) });
app.post('/register', async (req) => {
  const body = Register.parse(req.body);
  const exists = await db.query('select 1 from users where email = $1', [body.email.toLowerCase()]);
  if (exists.rows.length) throw new HttpError(409, 'An account with this email already exists');
  const userId = await db.transaction((tx) => createUser(tx, { ...body, tenantId: 'ten_platform', role: 'customer' }));
  const caller: Caller = { userId, role: 'customer', tenantId: 'ten_platform', name: body.name, email: body.email.toLowerCase() };
  return { token: await signToken(caller), user: { ...caller, tenantName: 'InsureHub', brandColor: '#4f46e5' } };
});

app.get('/me', async (req) => requireRole(req));

app.get('/demo-accounts', async () => {
  const { rows } = await db.query<{ email: string; name: string; role: string; tenant: string }>(
    `select u.email, u.name, u.role, t.name as tenant from users u join tenants t on t.id = u.tenant_id
     where u.email like '%.demo' or u.email in ('priya@example.com', 'rahul@example.com') order by t.kind desc, t.name, u.role`,
  );
  return { password: DEMO_PASSWORD, accounts: rows };
});

app.get('/tenants', async (req) => {
  requireRole(req, 'platform_admin');
  const { rows } = await db.query(
    `select t.*, (select count(*)::int from users u where u.tenant_id = t.id) as users from tenants t order by kind desc, name`,
  );
  return { tenants: rows };
});

const NewTenant = z.object({ name: z.string().min(2), adminEmail: z.string().email(), color: z.string().default('#0ea5e9') });
app.post('/tenants', async (req) => {
  const caller = requireRole(req, 'platform_admin');
  const body = NewTenant.parse(req.body);
  const tenantId = id('ten');
  await db.transaction(async (tx) => {
    await createTenant(tx, { id: tenantId, name: body.name, kind: 'insurer', color: body.color });
    await createUser(tx, { tenantId, email: body.adminEmail, name: `${body.name} Admin`, role: 'insurer_admin', password: DEMO_PASSWORD });
  });
  log.info('tenant onboarded', { tenantId, by: caller.userId, cid: req.cid });
  return { tenantId, adminEmail: body.adminEmail, password: DEMO_PASSWORD };
});

// ---- Profile and KYC (verify once, reused for every application)
const profileView = (p: any) => p && ({
  phone: p.phone, dob: p.dob, gender: p.gender, address: p.address, city: p.city, pincode: p.pincode,
  kyc: { status: p.kyc_status, idType: p.id_type, idLast4: p.id_last4, documentIds: p.kyc_document_ids, note: p.kyc_note, checks: p.kyc_checks, submittedAt: p.kyc_submitted_at, decidedAt: p.kyc_decided_at },
});
async function ensureProfile(userId: string) {
  await db.query('insert into profiles (user_id) values ($1) on conflict do nothing', [userId]);
  return (await db.query<any>('select * from profiles where user_id = $1', [userId])).rows[0];
}

app.get('/profile', async (req) => {
  const c = requireRole(req, 'customer');
  const u = (await db.query<any>('select name, email from users where id = $1', [c.userId])).rows[0];
  return { name: u.name, email: u.email, ...profileView(await ensureProfile(c.userId)) };
});

const Profile = z.object({
  phone: z.string().regex(/^[0-9 +-]{10,15}$/, 'Enter a 10-digit mobile number'),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter your date of birth'),
  gender: z.enum(['Female', 'Male', 'Other']),
  address: z.string().min(5), city: z.string().min(2), pincode: z.string().regex(/^\d{6}$/, 'PIN code has 6 digits'),
});
app.put('/profile', async (req) => {
  const c = requireRole(req, 'customer');
  const b = Profile.parse(req.body);
  await ensureProfile(c.userId);
  await db.query('update profiles set phone=$2, dob=$3, gender=$4, address=$5, city=$6, pincode=$7, updated_at=now() where user_id=$1',
    [c.userId, b.phone, b.dob, b.gender, b.address, b.city, b.pincode]);
  return profileView(await ensureProfile(c.userId));
});

const Kyc = z.object({
  idType: z.enum(KYC_ID_TYPES),
  idNumber: z.string().min(6, 'Enter the full ID number').max(20),
  documentIds: z.array(z.string()).min(1, 'Upload a photo or scan of the ID'),
});
app.post('/kyc', async (req) => {
  const c = requireRole(req, 'customer');
  const b = Kyc.parse(req.body);
  const p = await ensureProfile(c.userId);
  if (!p.dob || !p.address) throw new HttpError(422, 'Fill in your personal details first');
  if (p.kyc_status === 'VERIFIED') throw new HttpError(409, 'Your KYC is already verified');
  // Only the last 4 characters of the ID number are kept; the full number is never stored.
  const last4 = b.idNumber.replace(/\s/g, '').slice(-4).toUpperCase();
  await db.transaction(async (tx) => {
    await tx.query(`update profiles set id_type=$2, id_last4=$3, kyc_document_ids=$4, kyc_status='PENDING', kyc_note=$5, kyc_checks='{}', kyc_submitted_at=now() where user_id=$1`,
      [c.userId, b.idType, last4, b.documentIds, 'Checking your document…']);
    await publish(tx, 'identity', 'kyc.submitted', { userId: c.userId, idType: b.idType, documentIds: b.documentIds }, { correlationId: req.cid });
  });
  return { status: 'PENDING' };
});

async function decideKyc(tx: Tx, userId: string, status: 'VERIFIED' | 'REJECTED', note: string, by: string, cid?: string) {
  await tx.query('update profiles set kyc_status=$2, kyc_note=$3, kyc_decided_at=now() where user_id=$1', [userId, status, note]);
  await publish(tx, 'identity', 'kyc.decided', { userId, status, note, decidedBy: by }, { correlationId: cid });
}

// The AI service checks each uploaded ID. If every KYC document looks like an ID, verify automatically;
// otherwise leave it for a platform admin to review.
subscribe(db, log, 'identity', {
  'document.checked': async (ev, tx) => {
    const p = (await tx.query<any>(`select * from profiles where user_id = $1 and kyc_status = 'PENDING'`, [ev.data.ownerId])).rows[0];
    if (!p || !(p.kyc_document_ids as string[]).includes(ev.data.documentId)) return;
    const checks = { ...p.kyc_checks, [ev.data.documentId]: { match: ev.data.match, detected: ev.data.detected, confidence: ev.data.confidence, model: ev.data.model, note: ev.data.note } };
    await tx.query('update profiles set kyc_checks = $2 where user_id = $1', [p.user_id, checks]);
    const all = (p.kyc_document_ids as string[]).map((d) => checks[d]);
    if (all.some((x) => !x)) return;
    if (all.every((x) => x.match)) await decideKyc(tx, p.user_id, 'VERIFIED', `ID checked automatically (${all[0].model})`, 'AI document check', ev.meta.correlationId);
    else await tx.query('update profiles set kyc_note = $2 where user_id = $1', [p.user_id, 'The document did not look like the ID you selected. An admin will review it within a day.']);
  },
});

app.get('/kyc/reviews', async (req) => {
  requireRole(req, 'platform_admin');
  const { rows } = await db.query<any>(`select p.*, u.name, u.email from profiles p join users u on u.id = p.user_id where p.kyc_status <> 'NOT_STARTED' order by case p.kyc_status when 'PENDING' then 0 else 1 end, p.kyc_submitted_at desc`);
  return { reviews: rows.map((r) => ({ userId: r.user_id, name: r.name, email: r.email, ...profileView(r) })) };
});

const KycDecision = z.object({ status: z.enum(['VERIFIED', 'REJECTED']), note: z.string().min(3) });
app.post('/kyc/:userId/decision', async (req) => {
  const c = requireRole(req, 'platform_admin');
  const b = KycDecision.parse(req.body);
  const userId = (req.params as { userId: string }).userId;
  await db.transaction((tx) => decideKyc(tx, userId, b.status, b.note, c.name, req.cid));
  return { userId, status: b.status };
});

await start();
