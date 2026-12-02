import { z, money, type Line } from '@insurehub/kit';

/** Inputs a customer fills in per line. Validated at the API edge. */
export const QuoteInputs = {
  health: z.object({
    age: z.coerce.number().int().min(18).max(75),
    members: z.coerce.number().int().min(1).max(6).default(1),
    sumInsured: z.coerce.number().default(500000),
    cityTier: z.coerce.number().int().min(1).max(3).default(1),
    smoker: z.coerce.boolean().default(false),
  }),
  motor: z.object({
    vehicleValue: z.coerce.number().min(100000).max(10000000),
    vehicleAgeYears: z.coerce.number().int().min(0).max(15).default(2),
    engineCc: z.coerce.number().int().min(100).max(5000).default(1200),
    noClaimYears: z.coerce.number().int().min(0).max(5).default(0),
  }),
  travel: z.object({
    tripDays: z.coerce.number().int().min(1).max(180),
    travellers: z.coerce.number().int().min(1).max(6).default(1),
    region: z.enum(['asia', 'europe', 'worldwide']).default('asia'),
    oldestAge: z.coerce.number().int().min(1).max(85).default(35),
    sumInsured: z.coerce.number().default(4000000),
  }),
  life: z.object({
    age: z.coerce.number().int().min(18).max(65),
    sumInsured: z.coerce.number().min(2500000).max(50000000).default(10000000),
    termYears: z.coerce.number().int().min(10).max(40).default(30),
    smoker: z.coerce.boolean().default(false),
    annualIncome: z.coerce.number().min(200000).default(1200000),
  }),
} satisfies Record<Line, z.ZodTypeAny>;

const GST = 0.18;

export class PricingError extends Error {}
const NCB = [0, 0.2, 0.25, 0.35, 0.45, 0.5];

export interface Priced {
  basePremium: number;
  gst: number;
  premium: number;
  sumInsured: number;
  breakdown: { factor: string; value: string }[];
}

/** Transparent rating: every factor is returned so the UI and the AI explainer can show it. */
export function price(line: Line, raw: unknown, rateMultiplier: number): Priced {
  const out = (base: number, sumInsured: number, breakdown: Priced['breakdown']): Priced => {
    const basePremium = money(base * rateMultiplier);
    const gst = money(basePremium * GST);
    return { basePremium, gst, premium: money(basePremium + gst), sumInsured, breakdown: [...breakdown, { factor: 'Insurer rate', value: `×${rateMultiplier}` }] };
  };

  if (line === 'health') {
    const i = QuoteInputs.health.parse(raw);
    const ageF = i.age < 30 ? 1 : i.age < 45 ? 1.35 : i.age < 60 ? 2.1 : 3.2;
    const memF = 1 + (i.members - 1) * 0.55;
    const cityF = [1.15, 1.0, 0.9][i.cityTier - 1];
    const smokeF = i.smoker ? 1.25 : 1;
    const base = i.sumInsured * 0.018 * ageF * memF * cityF * smokeF;
    return out(base, i.sumInsured, [
      { factor: 'Sum insured', value: `INR ${i.sumInsured.toLocaleString('en-IN')} × 1.8%` },
      { factor: `Age ${i.age}`, value: `×${ageF}` },
      { factor: `${i.members} member(s)`, value: `×${memF.toFixed(2)}` },
      { factor: `City tier ${i.cityTier}`, value: `×${cityF}` },
      { factor: i.smoker ? 'Smoker' : 'Non-smoker', value: `×${smokeF}` },
    ]);
  }
  if (line === 'motor') {
    const i = QuoteInputs.motor.parse(raw);
    const idv = money(i.vehicleValue * Math.max(0.5, 1 - i.vehicleAgeYears * 0.1)); // insured declared value
    const ccF = i.engineCc < 1000 ? 0.9 : i.engineCc <= 1500 ? 1 : 1.2;
    const od = idv * 0.025 * ccF * (1 - NCB[i.noClaimYears]);
    const tp = i.engineCc < 1000 ? 2094 : i.engineCc <= 1500 ? 3416 : 7897;
    return out(od + tp, idv, [
      { factor: 'Insured declared value', value: `INR ${idv.toLocaleString('en-IN')}` },
      { factor: 'Own damage rate', value: '2.5% of IDV' },
      { factor: `Engine ${i.engineCc} cc`, value: `×${ccF}` },
      { factor: `No-claim bonus (${i.noClaimYears} yr)`, value: `-${NCB[i.noClaimYears] * 100}%` },
      { factor: 'Third-party premium', value: `INR ${tp}` },
    ]);
  }
  if (line === 'life') {
    const i = QuoteInputs.life.parse(raw);
    if (i.age + i.termYears > 75) throw new PricingError('Cover must end by age 75. Choose a shorter term.');
    if (i.sumInsured > i.annualIncome * 25) throw new PricingError(`Cover is limited to 25 times yearly income (up to INR ${(i.annualIncome * 25).toLocaleString('en-IN')}).`);
    const per1000 = i.age < 30 ? 0.85 : i.age < 40 ? 1.3 : i.age < 50 ? 2.6 : 5.2;
    const termF = 1 + (i.termYears - 20) * 0.012;
    const smokeF = i.smoker ? 1.8 : 1;
    const base = (i.sumInsured / 1000) * per1000 * termF * smokeF;
    return out(base, i.sumInsured, [
      { factor: 'Sum assured', value: `INR ${i.sumInsured.toLocaleString('en-IN')}` },
      { factor: `Age ${i.age}`, value: `INR ${per1000} per 1,000` },
      { factor: `${i.termYears}-year term`, value: `×${termF.toFixed(2)}` },
      { factor: i.smoker ? 'Tobacco user' : 'Non-tobacco', value: `×${smokeF}` },
    ]);
  }
  const i = QuoteInputs.travel.parse(raw);
  const regionF = { asia: 1, europe: 1.6, worldwide: 2.2 }[i.region];
  const ageF = i.oldestAge < 40 ? 1 : i.oldestAge < 60 ? 1.4 : 2.5;
  const siF = i.sumInsured / 4000000;
  const base = 45 * i.tripDays * i.travellers * regionF * ageF * siF;
  return out(base, i.sumInsured, [
    { factor: `${i.tripDays} days × ${i.travellers} traveller(s)`, value: 'INR 45 per day each' },
    { factor: `Region: ${i.region}`, value: `×${regionF}` },
    { factor: `Oldest traveller ${i.oldestAge}`, value: `×${ageF}` },
    { factor: 'Sum insured', value: `×${siF.toFixed(2)}` },
  ]);
}
