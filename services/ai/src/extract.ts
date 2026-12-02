import { llm, serviceUrl, type Db } from '@insurehub/kit';
import { scrub, tryChat } from './llm.ts';

export interface Extraction {
  fields: { provider?: string; billNumber?: string; billDate?: string; totalAmount?: number; currency?: string; lineItems?: { description: string; amount: number }[] };
  confidence: number;
  model: string;
}

/** JSON Schema handed to the model as structured-output format so small models return valid, typed JSON. */
const BILL_SCHEMA = {
  type: 'object',
  properties: {
    provider: { type: 'string', description: 'Hospital, garage, clinic or company that issued the bill' },
    billNumber: { type: 'string' },
    billDate: { type: 'string', description: 'YYYY-MM-DD' },
    totalAmount: { type: 'number', description: 'Grand total payable, as a number without currency symbols' },
    currency: { type: 'string' },
    lineItems: { type: 'array', items: { type: 'object', properties: { description: { type: 'string' }, amount: { type: 'number' } }, required: ['description', 'amount'] } },
    confidence: { type: 'number', description: '0 to 1: how sure you are the total and date are correct' },
  },
  required: ['provider', 'billDate', 'totalAmount', 'confidence'],
};

const SYSTEM = 'You read insurance claim bills and return only JSON matching the schema. Never invent values: use an empty string or 0 when a value is not on the bill.';

/** Rule-based fallback when no model is available: finds the total and a date with regexes. */
export function regexExtract(text: string): Extraction {
  const amount = [...text.matchAll(/(?:grand\s*total|total\s*(?:amount|payable)?|amount\s*payable|net\s*payable)[^\d\n]{0,60}([\d,]+(?:\.\d{1,2})?)/gi)]
    .map((m) => Number(m[1].replace(/,/g, '')))
    .filter((n) => n > 0);
  const date = text.match(/(\d{4}-\d{2}-\d{2})|(\d{2})[/-](\d{2})[/-](\d{4})/);
  const billDate = date ? (date[1] ?? `${date[4]}-${date[3]}-${date[2]}`) : undefined;
  const provider = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 3);
  return { fields: { provider, billDate, totalAmount: amount.length ? Math.max(...amount) : undefined, currency: 'INR' }, confidence: amount.length ? 0.5 : 0.1, model: 'rules (no model)' };
}

export async function extractDocument(db: Db, documentId: string, mimeType: string): Promise<Extraction> {
  const res = await fetch(`${serviceUrl('document')}/documents/${documentId}/content`, { headers: { 'x-internal': '1' } });
  if (!res.ok) throw new Error(`document service answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());

  if (mimeType.startsWith('image/')) {
    const model = llm.model.vision;
    if (!(await llm.has(model))) return { fields: {}, confidence: 0, model: `${model} not installed: needs manual check` };
    const out = await tryChat(db, 'extract-image', model, [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: 'Extract the bill details from this image.', images: [bytes.toString('base64')] },
    ], BILL_SCHEMA);
    return parse(out, model);
  }

  const text = mimeType === 'application/pdf' ? bytes.toString('latin1').replace(/[^\x20-\x7E\n]/g, ' ') : bytes.toString('utf8');
  const model = llm.model.fast;
  if (!(await llm.has(model))) return regexExtract(text);
  const { text: safe, restore } = scrub(text.slice(0, 6000));
  const out = await tryChat(db, 'extract-text', model, [{ role: 'system', content: SYSTEM }, { role: 'user', content: `Bill:\n${safe}` }], BILL_SCHEMA);
  const parsed = parse(out ? restore(out) : null, model);
  // If the model failed or missed the total, fall back to rules so the demo never dead-ends.
  return parsed.fields.totalAmount ? parsed : regexExtract(text);
}

function parse(out: string | null, model: string): Extraction {
  if (!out) return { fields: {}, confidence: 0, model: `${model} (failed)` };
  try {
    const j = JSON.parse(out);
    const { confidence, ...fields } = j;
    return { fields, confidence: Math.max(0, Math.min(1, Number(confidence ?? 0.6))), model };
  } catch {
    return { fields: {}, confidence: 0, model: `${model} (invalid JSON)` };
  }
}
