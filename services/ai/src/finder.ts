import { callService, llm, type Db, type Line } from '@insurehub/kit';
import { logCall, scrub, tryChat } from './llm.ts';

/**
 * Natural-language policy finder (RAG over every active product on the platform).
 *  1. Understand: a small model turns the request into structured needs (rules if no model).
 *  2. Retrieve: embed the request and rank product clauses by similarity (keywords if no model).
 *  3. Price: get live quotes from catalog for the extracted inputs.
 *  4. Rank: relevance + must-have cover + budget fit.
 *  5. Explain: the chat model recommends, citing the clauses it relied on.
 */
export interface Needs {
  line: Line | null; age?: number; members?: number; sumInsured?: number; budgetPerYear?: number; cityTier?: number; smoker?: boolean;
  mustHave: string[]; vehicleValue?: number; vehicleAgeYears?: number; engineCc?: number; tripDays?: number; travellers?: number;
  region?: 'asia' | 'europe' | 'worldwide'; termYears?: number; annualIncome?: number;
}

const NEEDS_SCHEMA = {
  type: 'object',
  properties: {
    line: { type: ['string', 'null'], enum: ['health', 'motor', 'travel', 'life', null], description: 'health = medical/hospital cover, motor = car, travel = trips abroad, life = term life cover for family' },
    age: { type: 'number', description: 'Age of the eldest person to cover' },
    members: { type: 'number', description: 'People to cover in health insurance' },
    sumInsured: { type: 'number', description: 'Cover amount in rupees, e.g. 500000 for 5 lakh, 10000000 for 1 crore' },
    budgetPerYear: { type: 'number', description: 'Budget for the premium in rupees' },
    smoker: { type: 'boolean' },
    mustHave: { type: 'array', items: { type: 'string' }, description: 'Specific things the person wants covered, in 1-4 words each' },
    vehicleValue: { type: 'number' }, vehicleAgeYears: { type: 'number' }, engineCc: { type: 'number' },
    tripDays: { type: 'number' }, travellers: { type: 'number' }, region: { type: 'string', enum: ['asia', 'europe', 'worldwide'] },
    termYears: { type: 'number' }, annualIncome: { type: 'number' },
  },
  required: ['line', 'mustHave'],
};

const num = (s: string) => {
  const m = s.toLowerCase().replace(/,/g, '').match(/([\d.]+)\s*(crore|cr|lakh|lac|l|k|thousand)?/);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  const unit = m[2] ?? '';
  return Math.round(n * (unit.startsWith('cr') ? 1e7 : unit.startsWith('la') || unit === 'l' ? 1e5 : unit === 'k' || unit === 'thousand' ? 1e3 : 1));
};

/** Rule-based understanding, used when no model is available (and to fill gaps the model leaves). */
export function ruleNeeds(q: string): Needs {
  const t = q.toLowerCase();
  const line: Line | null =
    /\b(term|life cover|life insurance|family.*(if i die|after me)|nominee|death)\b/.test(t) ? 'life'
      : /\b(car|bike|vehicle|motor|scooter|suv|hatchback|sedan)\b/.test(t) ? 'motor'
        : /\b(trip|travel|abroad|visa|schengen|holiday|vacation|flight|europe|thailand|dubai|usa)\b/.test(t) ? 'travel'
          : /\b(health|medical|hospital|mediclaim|maternity|surgery|illness|diabetes|parents|opd)\b/.test(t) ? 'health' : null;
  const n: Needs = { line, mustHave: [] };
  const age = t.match(/(\d{2})\s*(?:years?|yrs?|y\/o|-year-old|year old)/) ?? t.match(/\bage[d]?\s*(\d{2})/) ?? t.match(/\bi(?:'m| am)\s*(\d{2})\b/);
  if (age) n.age = Number(age[1]);
  const budget = t.match(/(?:budget|under|below|within|max(?:imum)?|upto|up to)\s*(?:of\s*)?(?:rs\.?|inr|₹)?\s*([\d.,]+\s*(?:k|lakh|lac|thousand|crore|cr)?)/);
  if (budget) n.budgetPerYear = num(budget[1]);
  const cover = t.match(/(?:cover|sum insured|sum assured|coverage)\s*(?:of\s*)?(?:rs\.?|inr|₹)?\s*([\d.,]+\s*(?:lakh|lac|crore|cr|l)\b)/) ?? t.match(/([\d.]+\s*(?:crore|cr))\b/);
  if (cover) n.sumInsured = num(cover[1]);
  const fam = t.match(/family of (\d)/);
  if (fam) n.members = Number(fam[1]);
  else if (/wife|husband|spouse|married|kids?|child|son|daughter|parents/.test(t)) n.members = 1 + (/(wife|husband|spouse|married)/.test(t) ? 1 : 0) + (t.match(/(\d)\s*(kids|children)/)?.[1] ? Number(t.match(/(\d)\s*(kids|children)/)![1]) : /kid|child|son|daughter/.test(t) ? 1 : 0) + (/parents/.test(t) ? 2 : 0);
  // Children described by age ("a 3 year old", "twins aged 5") count as members too.
  const kids = [...t.matchAll(/\b(\d{1,2})[- ]?(?:year|yr)s?[- ]old\b/g)].map((m) => Number(m[1])).filter((a) => a < 18).length;
  if (kids && !/kid|child|son|daughter/.test(t)) n.members = (n.members ?? 1 + (/(wife|husband|spouse|married)/.test(t) ? 1 : 0)) + kids;
  if (/smok|tobacco|cigarette/.test(t) && !/non[- ]?smok|don'?t smoke|no tobacco/.test(t)) n.smoker = true;
  const days = t.match(/(\d+)\s*(?:days|day)/);
  if (days) n.tripDays = Number(days[1]);
  const weeks = t.match(/(\d+)\s*weeks?/);
  if (!n.tripDays && weeks) n.tripDays = Number(weeks[1]) * 7;
  if (/europe|schengen|france|germany|italy|uk|london|paris|switzerland/.test(t)) n.region = 'europe';
  else if (/usa|america|canada|worldwide|world tour|australia/.test(t)) n.region = 'worldwide';
  else if (/thailand|dubai|singapore|bali|asia|japan|vietnam|malaysia/.test(t)) n.region = 'asia';
  const term = t.match(/(\d{2})\s*(?:year|yr)s?\s*(?:term|policy|cover)/);
  if (term) n.termYears = Number(term[1]);
  const income = t.match(/(?:earn|income|salary)\s*(?:of\s*)?(?:rs\.?|inr|₹)?\s*([\d.,]+\s*(?:k|lakh|lac|crore|cr|l)?)/);
  if (income) n.annualIncome = num(income[1]);
  const car = t.match(/(?:car|vehicle)\s*(?:worth|value|valued at|costs?)\s*(?:rs\.?|inr|₹)?\s*([\d.,]+\s*(?:k|lakh|lac|l)?)/);
  if (car) n.vehicleValue = num(car[1]);
  const carAge = t.match(/(\d+)\s*(?:years?|yrs?)\s*old\s*(?:car|vehicle)/);
  if (carAge) n.vehicleAgeYears = Number(carAge[1]);
  const wants: [RegExp, string][] = [
    [/maternity|pregnan|baby/, 'maternity'], [/opd|consultation|doctor visits/, 'OPD consultations'], [/room rent/, 'no room-rent limit'],
    [/cashless/, 'cashless hospitals'], [/pre-?existing|diabetes|bp|blood pressure/, 'pre-existing conditions'], [/check-?up/, 'health check-up'],
    [/zero dep|depreciation/, 'zero depreciation'], [/roadside|breakdown|towing/, 'roadside assistance'], [/engine/, 'engine protection'],
    [/adventure|trek|scuba|ski/, 'adventure sports'], [/delay/, 'trip delay'], [/baggage|luggage/, 'baggage loss'],
    [/critical illness|cancer|heart attack/, 'critical illness'], [/accident/, 'accidental death'], [/terminal/, 'terminal illness'], [/restore|refill/, 'restore benefit'],
  ];
  for (const [re, w] of wants) if (re.test(t)) n.mustHave.push(w);
  return n;
}

export async function understand(db: Db, query: string): Promise<{ needs: Needs; model: string }> {
  const rules = ruleNeeds(query);
  if (!(await llm.has(llm.model.fast))) return { needs: rules, model: 'rules' };
  const { text } = scrub(query);
  const out = await tryChat(db, 'finder-understand', llm.model.fast, [
    { role: 'system', content: 'Extract insurance needs from an Indian customer’s request. Amounts are in rupees: 1 lakh = 100000, 1 crore = 10000000. Leave out anything not stated. Return only JSON.' },
    { role: 'user', content: text },
  ], NEEDS_SCHEMA);
  if (!out) return { needs: rules, model: 'rules' };
  try {
    const j = JSON.parse(out) as Partial<Needs>;
    const clean = Object.fromEntries(Object.entries(j).filter(([, v]) => v !== null && v !== undefined && v !== 0 && (v as unknown) !== '')) as Partial<Needs>;
    // The model reads intent well; rules are better at exact numbers. Prefer rules for numbers they found.
    const merged: Needs = { ...clean, ...Object.fromEntries(Object.entries(rules).filter(([k, v]) => k !== 'mustHave' && k !== 'line' && v !== undefined)), line: (clean.line as Line) ?? rules.line, mustHave: [...new Set([...(clean.mustHave ?? []), ...rules.mustHave])].slice(0, 6) };
    return { needs: merged, model: llm.model.fast };
  } catch {
    return { needs: rules, model: 'rules' };
  }
}

const cosine = (a: number[], b: number[]) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
};
const words = (s: string) => (s.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((w) => !['the', 'and', 'for', 'with', 'want', 'need', 'cover', 'insurance', 'policy', 'plan', 'good', 'best', 'that', 'this', 'have', 'year', 'years'].includes(w));

export async function retrieve(db: Db, query: string, needs: Needs) {
  const { rows } = await db.query<{ product_id: string; line: Line; heading: string; content: string; embedding: number[] | null }>(
    `select c.product_id, p.line, c.heading, c.content, c.embedding from product_chunks c join products p on p.product_id = c.product_id
     where p.status = 'active' and ($1 is null or p.line = $1)`, [needs.line]);
  let qv: number[] | null = null;
  if (rows.some((r) => r.embedding) && (await llm.has(llm.model.embed))) {
    try {
      [qv] = await llm.embed([[query, ...needs.mustHave].join('. ')], 'query');
    } catch { qv = null; }
  }
  const qWords = new Set([...words(query), ...needs.mustHave.flatMap(words)]);
  const scored = rows.map((r) => {
    const kw = words(r.content).filter((w) => qWords.has(w)).length / Math.max(3, qWords.size);
    const comparable = !!(qv && r.embedding && r.embedding.length === qv.length);
    const sim = comparable ? cosine(qv!, r.embedding!) : 0;
    return { ...r, score: comparable ? sim * 0.8 + kw * 0.2 : kw };
  });
  return { chunks: scored.sort((a, b) => b.score - a.score), mode: qv ? `${llm.model.embed} vectors` : 'keywords' };
}

/** Quote inputs for catalog, from needs plus sensible defaults. */
export function quoteInputs(n: Needs, line: Line) {
  if (line === 'health') return { age: n.age ?? 32, members: n.members ?? 1, sumInsured: [300000, 500000, 1000000, 2500000].find((s) => s >= (n.sumInsured ?? 500000)) ?? 2500000, cityTier: n.cityTier ?? 1, smoker: !!n.smoker };
  if (line === 'motor') return { vehicleValue: n.vehicleValue ?? 800000, vehicleAgeYears: n.vehicleAgeYears ?? 2, engineCc: n.engineCc ?? 1200, noClaimYears: 0 };
  if (line === 'travel') return { tripDays: n.tripDays ?? 10, travellers: n.travellers ?? n.members ?? 1, region: n.region ?? 'asia', oldestAge: n.age ?? 35, sumInsured: 4000000 };
  const income = n.annualIncome ?? Math.max(1200000, Math.ceil((n.sumInsured ?? 10000000) / 25));
  return { age: n.age ?? 32, sumInsured: Math.min(n.sumInsured ?? 10000000, income * 25), termYears: n.termYears ?? Math.min(30, 75 - (n.age ?? 32)), smoker: !!n.smoker, annualIncome: income };
}

export async function recommend(db: Db, query: string, send: (o: unknown) => void, cid: string) {
  const t0 = Date.now();
  const { needs, model: needsModel } = await understand(db, query);
  const retrieval = await retrieve(db, query, needs);
  const line: Line = needs.line ?? (retrieval.chunks[0]?.line as Line) ?? 'health';
  needs.line = line;
  send({ type: 'needs', needs, model: needsModel, retrieval: retrieval.mode });

  const inputs = quoteInputs(needs, line);
  let quotes: any[] = [];
  let pricingNote: string | null = null;
  try {
    quotes = (await callService('catalog', '/quotes', { cid, body: { line, inputs } })).quotes;
  } catch (e: any) {
    pricingNote = e.message;
  }

  const byProduct = new Map<string, { heading: string; content: string; score: number }[]>();
  for (const c of retrieval.chunks.filter((c) => c.line === line)) {
    const list = byProduct.get(c.product_id) ?? [];
    if (list.length < 3 && c.heading !== 'Summary') list.push({ heading: c.heading, content: c.content, score: Number(c.score.toFixed(3)) });
    byProduct.set(c.product_id, list);
  }
  const { rows: products } = await db.query<any>(`select * from products where status = 'active' and line = $1`, [line]);
  const results = products.map((p) => {
    const clauses = byProduct.get(p.product_id) ?? [];
    const relevance = clauses.reduce((s, c) => s + c.score, 0) / Math.max(1, clauses.length);
    const allText = [...p.features, ...p.exclusions].join(' ').toLowerCase();
    const covered = needs.mustHave.filter((m) => words(m).some((w) => (p.features as string[]).join(' ').toLowerCase().includes(w)));
    const excluded = needs.mustHave.filter((m) => words(m).some((w) => (p.exclusions as string[]).join(' ').toLowerCase().includes(w)));
    const quote = quotes.find((q) => q.productId === p.product_id);
    const within = needs.budgetPerYear && quote ? quote.premium <= needs.budgetPerYear : null;
    const cheapest = Math.min(...quotes.map((q) => q.premium));
    const priceScore = quote ? cheapest / quote.premium : 0;
    const score = relevance * 0.45 + (needs.mustHave.length ? (covered.length - excluded.length) / needs.mustHave.length : 0.5) * 0.3 + priceScore * 0.15 + (within === false ? -0.2 : within ? 0.1 : 0);
    const reasons: string[] = [];
    if (covered.length) reasons.push(`Covers what you asked for: ${covered.join(', ')}`);
    if (excluded.length) reasons.push(`Excludes or limits: ${excluded.join(', ')}`);
    if (within === true) reasons.push(`Within your budget of ₹${needs.budgetPerYear!.toLocaleString('en-IN')}`);
    if (within === false) reasons.push(`Above your budget by ₹${Math.round(quote.premium - needs.budgetPerYear!).toLocaleString('en-IN')}`);
    if (quote && quote.premium === cheapest) reasons.push('Lowest price for this cover');
    void allText;
    return {
      productId: p.product_id, productName: p.name, insurer: p.insurer, line, score: Number(score.toFixed(3)), reasons, clauses,
      premium: quote?.premium ?? null, sumInsured: quote?.sumInsured ?? null, quoteId: quote?.quoteId ?? null, withinBudget: within,
      features: p.features,
    };
  }).sort((a, b) => b.score - a.score);
  send({ type: 'results', line, inputs, pricingNote, results });

  // Explanation, grounded only in the retrieved clauses and live prices.
  const top = results.slice(0, 3);
  const model = llm.model.chat;
  if (!(await llm.has(model)) || !top.length) {
    const best = top[0];
    send({ type: 'token', text: best
      ? `Best match: ${best.productName} from ${best.insurer}${best.premium ? ` at ₹${Math.round(best.premium).toLocaleString('en-IN')} a ${line === 'travel' ? 'trip' : 'year'}` : ''}. ${best.reasons.join('. ')}. Compare the matching clauses under each option before you apply.`
      : 'No products matched. Try describing the cover in different words.' });
    send({ type: 'done', model: 'rules', ms: Date.now() - t0 });
    return;
  }
  const context = top.map((r, i) => `Option ${i + 1}: ${r.productName} by ${r.insurer}, premium ₹${r.premium ?? 'n/a'}, cover ₹${r.sumInsured ?? 'n/a'}.\nRelevant clauses:\n${r.clauses.map((c) => `- ${c.content}`).join('\n')}`).join('\n\n');
  const { text: safeQ } = scrub(query);
  let answer = '';
  try {
    for await (const piece of llm.chatStream(model, [
      { role: 'system', content: 'You help an Indian customer choose insurance on a comparison platform. Use ONLY the options and clauses given. Recommend the best option for their request in 2 short paragraphs: why it fits (cite "Option N"), and one trade-off or thing to check. Mention prices in ₹. Under 130 words. Never invent cover that is not in the clauses.' },
      { role: 'user', content: `Request: ${safeQ}\n\n${context}` },
    ])) {
      answer += piece;
      send({ type: 'token', text: piece });
    }
    await logCall(db, 'policy-finder', model, safeQ, answer, Date.now() - t0, true);
  } catch (err) {
    send({ type: 'token', text: `(The model stopped: ${String(err).slice(0, 100)})` });
  }
  send({ type: 'done', model, ms: Date.now() - t0 });
}
