import { llm, serviceUrl, type Db, type DocCategory } from '@insurehub/kit';
import { tryChat } from './llm.ts';

/**
 * Document check: does the uploaded file look like what the customer said it is?
 * Vision model for photos and scans; keywords for text files; file-type rules when no model is installed.
 * The result is advice for the underwriter and the KYC queue, never a final decision.
 */
export const LABELS = ['id_card', 'passport', 'driving_licence', 'vehicle_registration', 'car_photo', 'medical_report', 'bill', 'salary_slip', 'tax_return', 'other'] as const;
type Label = (typeof LABELS)[number];

const EXPECTED: Partial<Record<DocCategory, Label[]>> = {
  id_proof: ['id_card', 'passport', 'driving_licence'],
  address_proof: ['id_card', 'passport', 'driving_licence', 'bill'],
  passport: ['passport'],
  driving_licence: ['driving_licence', 'id_card'],
  vehicle_rc: ['vehicle_registration'],
  vehicle_photo: ['car_photo'],
  damage_photo: ['car_photo'],
  medical_report: ['medical_report', 'bill'],
  discharge_summary: ['medical_report', 'bill'],
  income_proof: ['salary_slip', 'tax_return'],
  claim_evidence: ['bill', 'medical_report'],
  repair_estimate: ['bill'],
};
export const CHECKABLE = Object.keys(EXPECTED) as DocCategory[];

const KEYWORDS: [Label, RegExp][] = [
  ['passport', /passport|republic of india.*type\s*p|nationality/i],
  ['driving_licence', /driving licen[cs]e|\bDL\s*no|transport department/i],
  ['vehicle_registration', /registration certificate|blue ?book|chassis|engine no|owner name.*reg/i],
  ['salary_slip', /salary slip|payslip|net pay|basic pay|gross earnings/i],
  ['tax_return', /income tax return|ITR|assessment year/i],
  ['medical_report', /haemoglobin|hba1c|lipid|blood sugar|diagnosis|discharge summary|pathology|report/i],
  ['bill', /invoice|bill no|total amount|grand total|amount payable|receipt/i],
  ['id_card', /aadhaar|permanent account number|income tax department|\bPAN\b|voter|election commission|identity card/i],
  ['car_photo', /photo of car|vehicle photo/i],
];

const SCHEMA = {
  type: 'object',
  properties: {
    detected: { type: 'string', enum: [...LABELS] },
    readable: { type: 'boolean', description: 'Is the text or subject clear enough to verify?' },
    notes: { type: 'string', description: 'One short sentence on what you see. Do not repeat any ID numbers.' },
    confidence: { type: 'number' },
  },
  required: ['detected', 'readable', 'notes', 'confidence'],
};

export interface CheckResult { detected: Label; match: boolean; confidence: number; note: string; model: string }

export async function checkDocument(db: Db, documentId: string, category: DocCategory, mimeType: string): Promise<CheckResult> {
  const expected = EXPECTED[category] ?? ['other'];
  const res = await fetch(`${serviceUrl('document')}/documents/${documentId}/content`, { headers: { 'x-internal': '1' } });
  if (!res.ok) throw new Error(`document service answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());

  if (mimeType.startsWith('image/') && (await llm.has(llm.model.vision))) {
    const out = await tryChat(db, 'document-check', llm.model.vision, [
      { role: 'system', content: `You classify documents uploaded to an Indian insurance platform. Choose one label: ${LABELS.join(', ')}. Return only JSON.` },
      { role: 'user', content: 'What kind of document or photo is this?', images: [bytes.toString('base64')] },
    ], SCHEMA);
    if (out) {
      try {
        const j = JSON.parse(out) as { detected: Label; readable: boolean; notes: string; confidence: number };
        const match = expected.includes(j.detected) && j.readable !== false;
        return { detected: j.detected, match, confidence: Math.max(0, Math.min(1, Number(j.confidence) || 0.6)), note: j.readable === false ? 'Image is hard to read. ' + j.notes : j.notes, model: llm.model.vision };
      } catch { /* fall through to rules */ }
    }
  }

  if (mimeType === 'text/plain' || mimeType === 'application/pdf') {
    const text = bytes.toString(mimeType === 'text/plain' ? 'utf8' : 'latin1');
    const hit = KEYWORDS.find(([, re]) => re.test(text));
    if (hit) {
      const match = expected.includes(hit[0]);
      return { detected: hit[0], match, confidence: 0.55, note: match ? 'Wording matches this document type.' : `Wording reads like a ${hit[0].replace(/_/g, ' ')}.`, model: 'keyword rules' };
    }
  }
  // No model and no wording to go on: accept on file type, and say so.
  return {
    detected: expected[0], match: true, confidence: 0.4,
    note: mimeType.startsWith('image/') ? `No vision model installed (${llm.model.vision}); only the file type was checked.` : 'Only the file type was checked.',
    model: 'file-type rules',
  };
}
