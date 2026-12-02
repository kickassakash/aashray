/**
 * End-to-end smoke test AND demo seeder. Run while `npm run dev` is up:  npm run smoke
 * Walks the real-life flow through the gateway, like the web app does, and asserts each step:
 * AI policy finder → KYC → application with declarations and documents → underwriting (auto and manual
 * with premium loading) → payment → active policy → claims with evidence → AI triage → decision → payout.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const API = process.env.GATEWAY ?? 'http://127.0.0.1:8080/api';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
let failures = 0;
const ok = (msg: string) => console.log(`  \x1b[32m✓\x1b[0m ${msg}`);
const bad = (msg: string) => { failures++; console.log(`  \x1b[31m✗\x1b[0m ${msg}`); };
const sample = (f: string) => new URL(`../samples/${f}`, import.meta.url);

async function call(path: string, token?: string, body?: unknown, method?: string) {
  const res = await fetch(`${API}${path}`, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`${path} → ${res.status} ${data.error ?? ''}`), { status: res.status });
  return data;
}
async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const login = async (email: string) => (await call('/identity/login', undefined, { email, password: 'demo1234' })).token as string;
async function upload(token: string, file: string, category: string, reference: string | null = null) {
  const mimeType = file.endsWith('.png') ? 'image/png' : 'text/plain';
  let bytes = readFileSync(sample(file));
  if (mimeType === 'text/plain') {
    const text = bytes.toString('utf8').replace(/\d{4}-\d{2}-\d{2}/g, () => day(-3)).replace(/\d{2}\/\d{2}\/\d{4}/g, () => day(-3).split('-').reverse().join('/'));
    writeFileSync(sample(file), text);
    bytes = Buffer.from(text);
  }
  return (await call('/document/documents', token, { filename: file, mimeType, contentBase64: bytes.toString('base64'), category, reference })).documentId as string;
}
async function stream(path: string, token: string | undefined, body: unknown) {
  const res = await fetch(`${API}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
}

/** Quote → application → documents → submit → (decision) → pay → ACTIVE. */
async function buy(token: string, line: string, inputs: unknown, pick: number, declarations: Record<string, unknown>, docs: Record<string, [string, string][]>, startDate: string, underwriter?: () => Promise<void>) {
  const q = await call('/catalog/quotes', undefined, { line, inputs });
  const quote = q.quotes[pick];
  const app = await call('/policy/policies', token, { quoteId: quote.quoteId, startDate });
  const documents: Record<string, string[]> = {};
  for (const [key, files] of Object.entries(docs)) documents[key] = await Promise.all(files.map(([f, cat]) => upload(token, f, cat, app.policyId)));
  await call(`/policy/policies/${app.policyId}/application`, token, { declarations, documents }, 'PUT');
  const sub = await call(`/policy/policies/${app.policyId}/submit`, token, {});
  if (sub.status === 'UNDER_REVIEW' && underwriter) await underwriter.call(null);
  const approved = await until(`${line} approval`, async () => {
    const p = await call(`/policy/policies/${app.policyId}`, token);
    return p.status === 'AWAITING_PAYMENT' && p;
  });
  await call(`/policy/policies/${app.policyId}/pay`, token, {});
  const active = await until(`${line} ACTIVE`, async () => {
    const p = await call(`/policy/policies/${app.policyId}`, token);
    return p.status === 'ACTIVE' && p;
  });
  return { quote, sub, approved, active };
}

console.log('\nAashray smoke test\n');

console.log('1. Platform');
const health = await call('/system/health');
const down = health.services.filter((s: any) => !s.ok).map((s: any) => s.service);
down.length ? bad(`services down: ${down.join(', ')}`) : ok(`all ${health.services.length} services healthy behind the gateway`);
const st = await call('/ai/status');
ok(`${st.provider.label} ${st.provider.running ? "available" : "NOT available (AI uses fallbacks)"}; ${st.models.filter((m: any) => m.installed).length}/${st.models.length} models installed`);

console.log('\n2. AI policy finder (RAG, public)');
await until('products indexed', async () => {
  const lines = await stream('/ai/finder', undefined, { query: 'term life cover of 1 crore for my family, I am 35' });
  return lines.find((l) => l.type === 'results')?.results.length === 3;
}, 60_000);
const finder = await stream('/ai/finder', undefined, { query: "I'm 34, married with a 3 year old daughter in Pune. Want health cover with maternity and no room rent limit, budget under 30k" });
const needs = finder.find((l) => l.type === 'needs');
const results = finder.find((l) => l.type === 'results');
const explanation = finder.filter((l) => l.type === 'token').map((l) => l.text).join('');
needs?.needs.line === 'health' ? ok(`understood (${needs.model}): health, age ${needs.needs.age}, ${needs.needs.members} people, budget ₹${needs.needs.budgetPerYear}, wants ${needs.needs.mustHave.join(', ')}`) : bad(`finder misread the line: ${JSON.stringify(needs?.needs)}`);
results?.results.length ? ok(`top pick: ${results.results[0].productName} (${results.results[0].insurer}) ₹${results.results[0].premium}; ${results.results[0].reasons[0] ?? ''}`) : bad('finder returned no results');
explanation ? ok(`explanation: "${explanation.slice(0, 80).replace(/\n/g, ' ')}…"`) : bad('no explanation');

console.log('\n3. KYC, once per customer');
const rahul = await login('rahul@example.com');
try {
  await buy(rahul, 'travel', { tripDays: 7, travellers: 1, region: 'asia', oldestAge: 39 }, 0, {}, {}, day(0));
  bad('application without KYC was accepted');
} catch (e: any) {
  /KYC|complete/i.test(e.message) ? ok('submitting without KYC is refused') : bad(`unexpected: ${e.message}`);
}
const idDoc = await upload(rahul, 'driving-licence.png', 'id_proof');
await call('/identity/kyc', rahul, { idType: 'Driving licence', idNumber: 'KA0120150000000', documentIds: [idDoc] });
const kyc = await until('KYC verified', async () => {
  const p = await call('/identity/profile', rahul);
  return p.kyc.status === 'VERIFIED' && p.kyc;
});
ok(`Rahul's KYC verified: ${kyc.note}; only the last 4 characters (${kyc.idLast4}) are stored`);

console.log('\n4. Applications with documents and underwriting');
const priya = await login('priya@example.com');
const healthBuy = await buy(priya, 'health', { age: 34, members: 3, sumInsured: 1000000, cityTier: 1, smoker: false }, 0,
  { heightCm: 162, weightKg: 58, conditions: [], hospitalisedLast3y: false, tobacco: false, members: 'Priya 34, Arjun 36, Meera 3' },
  { medical: [['medical-report.txt', 'medical_report']] }, day(-60));
ok(`health: ${healthBuy.active.number} ${healthBuy.sub.status === 'AWAITING_PAYMENT' ? 'auto-approved' : 'reviewed'} → paid → ACTIVE`);

const motorBuy = await buy(rahul, 'motor', { vehicleValue: 750000, vehicleAgeYears: 3, engineCc: 1197, noClaimYears: 1 }, 2,
  { registrationNumber: 'KA 01 AB 1234', make: 'Maruti Swift VXi', year: 2023, fuel: 'Petrol', claimsLast3y: 0, existingDamage: '' },
  { rc: [['rc-blue-book.png', 'vehicle_rc']], photos: [['car-front.png', 'vehicle_photo'], ['car-back.png', 'vehicle_photo'], ['car-left.png', 'vehicle_photo'], ['car-right.png', 'vehicle_photo']], licence: [['driving-licence.png', 'driving_licence']] },
  day(-30));
ok(`motor: ${motorBuy.active.number} with RC, 4 car photos and licence → ${motorBuy.sub.status === 'AWAITING_PAYMENT' ? 'auto-approved' : 'reviewed'} → ACTIVE`);

let lifeLoading = 0;
const lifeQuotes = await call('/catalog/quotes', undefined, { line: 'life', inputs: { age: 34, sumInsured: 15000000, termYears: 30, smoker: false, annualIncome: 1740000 } });
const lifeTenant = lifeQuotes.quotes[0].tenantId.replace('ten_', '');
const lifeBuy = await buy(priya, 'life', { age: 34, sumInsured: 15000000, termYears: 30, smoker: false, annualIncome: 1740000 }, 0,
  { heightCm: 162, weightKg: 58, conditions: ['High blood pressure'], medications: 'Amlodipine 5 mg', hospitalisedLast3y: false, tobacco: false, occupation: 'Salaried', annualIncome: 1740000, nomineeName: 'Arjun Sharma', nomineeRelation: 'Spouse', nomineeDob: '1990-02-11' },
  { income: [['salary-slip.txt', 'income_proof']], medical: [['medical-report.txt', 'medical_report']] }, day(-5),
  async () => {
    const uw = await login(`claims@${lifeTenant}.demo`);
    const queue = await call('/policy/policies?status=UNDER_REVIEW', uw);
    const appn = queue.policies[0];
    const docs = await call(`/document/documents?reference=${appn.id}`, uw);
    docs.documents.length >= 2 ? ok(`underwriter at ${lifeTenant} sees the application and its ${docs.documents.length} shared documents`) : bad('underwriter cannot see shared documents');
    const other = await login(lifeTenant === 'nirbhay' ? 'claims@kavach.demo' : 'claims@nirbhay.demo');
    try { await call(`/document/documents/${docs.documents[0].id}`, other); bad('another insurer could open the document'); } catch (e: any) { e.status === 404 ? ok('another insurer cannot open these documents') : bad(e.message); }
    const analysis = await until('underwriting note', async () => { const a = await call(`/ai/applications/${appn.id}/analysis`, uw); return a.status === 'done' && a; });
    ok(`AI underwriting note (${analysis.result.model}): "${analysis.result.summary.slice(0, 70)}…"`);
    await call(`/policy/policies/${appn.id}/decision`, uw, { decision: 'APPROVED', loadingPercent: 25, note: 'Accepted with a loading for controlled hypertension.' });
    lifeLoading = 25;
  });
lifeBuy.approved.loadingPercent === lifeLoading && lifeBuy.approved.premium > lifeBuy.quote.premium
  ? ok(`life: declared condition → manual underwriting → +25% loading (₹${Math.round(lifeBuy.quote.premium)} → ₹${Math.round(lifeBuy.approved.premium)}) → paid → ACTIVE`)
  : bad('life loading was not applied');

const travelBuy = await buy(priya, 'travel', { tripDays: 30, travellers: 1, region: 'asia', oldestAge: 34, sumInsured: 4000000 }, 0,
  { destinations: 'Thailand, Vietnam', tripStart: day(-10), conditions: [] }, { passport: [['passport.png', 'passport']] }, day(-10));
ok(`travel: ${travelBuy.active.number} ACTIVE`);
const pdf = await until('policy PDF', async () => (await call(`/document/documents?reference=${healthBuy.active.id}`, priya)).documents.find((d: any) => d.category === 'policy_schedule'));
ok(`policy schedule PDF in Priya's vault: ${pdf.filename}`);
const vault = await call('/document/documents', priya);
const checked = vault.documents.filter((d: any) => d.check.status !== 'pending').length;
ok(`Priya's vault holds ${vault.documents.length} documents; ${checked} already checked by AI`);

console.log('\n5. Claims with evidence and AI triage');
const bill = await upload(priya, 'hospital-bill.txt', 'claim_evidence');
const ex = await call('/ai/extract', priya, { documentId: bill });
ex.fields.totalAmount ? ok(`bill read by ${ex.model}: total ₹${ex.fields.totalAmount}`) : bad(`no total read (${ex.model})`);
const honest = await call('/claims/claims', priya, { policyId: healthBuy.active.id, amountClaimed: Number(ex.fields.totalAmount) || 85540, incidentDate: day(-6), description: 'Admitted for acute appendicitis; laparoscopic appendectomy.', documents: { bills: [bill] } });
const dupe = await upload(priya, 'hospital-bill.txt', 'claim_evidence');
const shady = await call('/claims/claims', priya, { policyId: travelBuy.active.id, amountClaimed: 250000, incidentDate: day(-4), description: 'Hospital treatment during my trip, bill attached.', documents: { bills: [dupe] } });
try {
  await call('/claims/claims', rahul, { policyId: motorBuy.active.id, amountClaimed: 34692, incidentDate: day(-5), description: 'Rear-ended at a signal.', documents: { damage: [] } });
  bad('motor claim without photos was accepted');
} catch { ok('motor claim without damage photos is refused'); }
const motorClaim = await call('/claims/claims', rahul, {
  policyId: motorBuy.active.id, amountClaimed: 34692, incidentDate: day(-5), description: 'Rear-ended at a signal; bumper and headlamp damaged.',
  documents: { damage: [await upload(rahul, 'damage-front.png', 'damage_photo'), await upload(rahul, 'damage-side.png', 'damage_photo')], estimate: [await upload(rahul, 'garage-invoice.txt', 'repair_estimate')] },
});
for (const [c, t] of [[honest, priya], [shady, priya], [motorClaim, rahul]] as const) {
  const scored = await until(`AI score for ${c.number}`, async () => { const x = await call(`/claims/claims/${c.claimId}`, t); return x.status === 'IN_REVIEW' && x.ai && x; }, 120_000);
  ok(`${c.number}: risk ${scored.ai.score} (${scored.ai.band}) — ${scored.ai.reasons[0]}`);
}
const claimTenant = healthBuy.active.tenantId.replace('ten_', '');
const adj = await login(`claims@${claimTenant}.demo`);
const claimDocs = await call(`/document/documents?reference=${honest.claimId}`, adj);
claimDocs.documents.length ? ok('adjuster can open the claim evidence') : bad('claim evidence not shared with the adjuster');
await call(`/claims/claims/${honest.claimId}/decision`, adj, { decision: 'APPROVED', amountApproved: Number(ex.fields.totalAmount) || 85540, note: 'Bills match the claim; approved in full.' });
await until('payout notification', async () => (await call('/notification/notifications', priya)).notifications.find((n: any) => n.title === 'Claim payout sent'));
ok('claim approved → payout → live notification');

console.log('\n6. Admin views');
const admin = await login('admin@insurehub.demo');
const allDocs = await call('/document/documents', admin);
ok(`admin document vault: ${allDocs.documents.length} documents across all customers`);
const reviews = await call('/identity/kyc/reviews', admin);
ok(`KYC queue: ${reviews.reviews.length} customers (${reviews.reviews.filter((r: any) => r.kyc.status === 'VERIFIED').length} verified)`);
const dash = await until('dashboards', async () => { const d = await call('/audit/dashboards', admin); return d.kpi.policiesSold >= 4 && d; });
ok(`dashboard: ${dash.kpi.policiesSold} policies, ${dash.kpi.applications} applications (${dash.kpi.autoApproved} auto-approved), premium ₹${Math.round(dash.kpi.premium)}`);

console.log(failures ? `\n\x1b[31m${failures} check(s) failed\x1b[0m\n` : '\n\x1b[32mAll checks passed.\x1b[0m Demo data is seeded; open http://localhost:5173\n');
process.exit(failures ? 1 : 0);
