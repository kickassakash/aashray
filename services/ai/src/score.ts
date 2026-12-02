import { llm, type Db, type EventPayload } from '@insurehub/kit';
import type { Extraction } from './extract.ts';
import { scrub, tryChat } from './llm.ts';

const inr = (n: number) => `INR ${Math.round(n).toLocaleString('en-IN')}`;

/**
 * Fraud / anomaly score: explainable rules first (each adds points and a reason),
 * then a small model writes a one-paragraph note for the adjuster. It never decides.
 */
export async function scoreClaim(
  db: Db,
  claim: EventPayload<'claim.submitted'>,
  extractions: (Extraction & { documentId: string })[],
  duplicates: { documentId: string; otherClaimId: string }[],
) {
  const reasons: [number, string][] = [];
  const days = (Date.parse(claim.incidentDate) - Date.parse(claim.policyStartDate)) / 86_400_000;
  if (days < 30) reasons.push([25, `Incident ${Math.max(0, Math.round(days))} day(s) after the policy started`]);
  if (claim.amountClaimed > claim.sumInsured * 0.8) reasons.push([20, `Claim is ${Math.round((claim.amountClaimed / claim.sumInsured) * 100)}% of the sum insured`]);
  if (!claim.documentIds.length) reasons.push([15, 'No supporting documents attached']);
  for (const d of duplicates) reasons.push([35, `The same bill was already used on claim ${d.otherClaimId}`]);

  const billTotal = extractions.reduce((s, e) => s + (Number(e.fields.totalAmount) || 0), 0);
  if (billTotal > 0 && claim.amountClaimed > billTotal * 1.1) reasons.push([30, `Claimed ${inr(claim.amountClaimed)} but the bills total ${inr(billTotal)}`]);
  if (extractions.some((e) => e.confidence < 0.5)) reasons.push([5, 'At least one bill could not be read reliably']);
  for (const e of extractions) {
    if (e.fields.billDate && e.fields.billDate < claim.incidentDate) reasons.push([10, `Bill dated ${e.fields.billDate}, before the incident on ${claim.incidentDate}`]);
  }

  const score = Math.min(100, reasons.reduce((s, [p]) => s + p, 0));
  const band = score < 30 ? 'low' : score < 60 ? 'medium' : 'high';
  const reasonText = reasons.length ? [...reasons].sort((a, b) => b[0] - a[0]).map(([, r]) => r) : ['No risk signals found'];

  let summary = `${band === 'low' ? 'Low' : band === 'medium' ? 'Medium' : 'High'} risk (${score}/100). ${reasonText.join('; ')}.` +
    (billTotal ? ` Bills read: ${inr(billTotal)} against ${inr(claim.amountClaimed)} claimed.` : '');
  let model = 'rules';
  if (await llm.has(llm.model.fast)) {
    // No personal data in this prompt: only amounts, dates and rule results.
    const out = await tryChat(db, 'claim-summary', llm.model.fast, [
      { role: 'system', content: 'You write a 2-sentence triage note for an insurance claims adjuster. Be factual, neutral, and do not recommend approving or rejecting.' },
      { role: 'user', content: JSON.stringify({ line: claim.line, amountClaimed: claim.amountClaimed, sumInsured: claim.sumInsured, billsTotal: billTotal, daysSincePolicyStart: Math.round(days), riskScore: score, signals: reasonText, description: scrub(claim.description.slice(0, 400)).text }) },
    ]);
    if (out) {
      summary = out.trim();
      model = `rules + ${llm.model.fast}`;
    }
  }
  return { score, band: band as 'low' | 'medium' | 'high', reasons: reasonText, summary, model };
}
