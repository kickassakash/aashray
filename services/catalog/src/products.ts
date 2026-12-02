import type { Line } from '@insurehub/kit';

/** Product definition as stored (one row per version). */
export interface ProductSpec {
  line: Line;
  name: string;
  baseRate: number;
  sumInsuredOptions: number[];
  features: string[];
  exclusions: string[];
  waitingPeriods: string[];
  claimSteps: string[];
}

/** Each seeded insurer gets one product per line; rates and terms differ so quotes are worth comparing. */
const flavour: Record<string, { rate: number; tag: string; extra: Record<Line, string[]>; strict: Record<Line, string[]> }> = {
  ten_suraksha: {
    rate: 1.0,
    tag: 'Suraksha',
    extra: {
      health: ['Cashless treatment at 8,000+ network hospitals', 'No room-rent limit'],
      motor: ['24x7 roadside assistance', 'Cashless repairs at 4,500+ garages'],
      travel: ['Trip delay cover after 6 hours (INR 2,000 per 6 hours)'],
      life: ['Accidental death benefit: extra 100% of the sum assured'],
    },
    strict: { health: ['Cosmetic or aesthetic treatment'], motor: ['Driving without a valid licence'], travel: ['Adventure sports'], life: ['Death from hazardous sports in the first 3 years'] },
  },
  ten_nirbhay: {
    rate: 0.92,
    tag: 'Nirbhay',
    extra: {
      health: ['Free annual health check-up', 'Restore benefit: sum insured refilled once a year'],
      motor: ['Engine protection add-on included'],
      travel: ['Adventure sports covered up to INR 5,00,000'],
      life: ['Waiver of premium if diagnosed with a critical illness'],
    },
    strict: {
      health: ['Cosmetic or aesthetic treatment', 'Room rent above 1% of sum insured per day'],
      motor: ['Driving without a valid licence', 'Consumables (oil, nuts, bolts)'],
      travel: ['Pre-existing conditions'],
      life: ['Death from hazardous sports or occupations not declared'],
    },
  },
  ten_kavach: {
    rate: 1.08,
    tag: 'Kavach',
    extra: {
      health: ['Maternity cover after 24 months', 'OPD consultations up to INR 10,000 a year', 'No room-rent limit'],
      motor: ['Zero depreciation included', 'Key and lock replacement'],
      travel: ['Pre-existing conditions covered in emergencies', 'Trip delay cover after 4 hours'],
      life: ['Terminal illness benefit: 50% paid early on diagnosis', 'Option to increase cover at marriage or childbirth'],
    },
    strict: { health: [], motor: ['Driving without a valid licence'], travel: [], life: [] },
  },
};

const common: Record<Line, Omit<ProductSpec, 'name' | 'baseRate'>> = {
  health: {
    line: 'health',
    sumInsuredOptions: [300000, 500000, 1000000, 2500000],
    features: ['In-patient hospitalisation', 'Pre-hospitalisation (60 days) and post-hospitalisation (90 days)', 'Day-care procedures', 'Ambulance up to INR 3,000 per hospitalisation'],
    exclusions: ['Self-inflicted injury', 'Treatment outside India', 'Non-medical items such as gloves and toiletries'],
    waitingPeriods: ['30 days for any illness, except accidents', '24 months for named ailments such as cataract and hernia', '36 months for pre-existing diseases'],
    claimSteps: ['Inform the insurer within 48 hours of an emergency admission', 'Upload the final hospital bill, discharge summary and prescriptions', 'Claims are settled within 30 days of the last document'],
  },
  motor: {
    line: 'motor',
    sumInsuredOptions: [],
    features: ['Own damage from accident, fire, theft and flood', 'Third-party liability as per the Motor Vehicles Act', 'Personal accident cover for the owner-driver of INR 15,00,000'],
    exclusions: ['Driving under the influence of alcohol or drugs', 'Normal wear and tear, mechanical breakdown', 'Use outside the geographical area'],
    waitingPeriods: ['Cover starts when the payment succeeds; no waiting period'],
    claimSteps: ['Report the incident within 7 days; file an FIR for theft', 'Upload the repair estimate or garage invoice and photos', 'A surveyor may inspect the vehicle before approval'],
  },
  travel: {
    line: 'travel',
    sumInsuredOptions: [2500000, 4000000, 8000000],
    features: ['Emergency medical expenses abroad', 'Loss of checked-in baggage up to INR 50,000', 'Trip cancellation for covered reasons', 'Loss of passport assistance'],
    exclusions: ['Travel against medical advice', 'War and civil unrest', 'Losses not reported to local police within 24 hours'],
    waitingPeriods: ['Cover starts on the trip start date'],
    claimSteps: ['Call the 24x7 assistance line before any planned treatment', 'Upload medical bills, boarding passes and police reports where relevant', 'Claims are paid in INR at the exchange rate on the bill date'],
  },
  life: {
    line: 'life',
    sumInsuredOptions: [5000000, 10000000, 20000000],
    features: ['Pays the full sum assured to your nominee on death during the term', 'Premium stays the same for the whole term', 'Tax benefit on premiums under Section 80C (as per current law)'],
    exclusions: ['Suicide within 12 months of the policy start (80% of premiums refunded)', 'Death caused by an undeclared pre-existing condition', 'Death while committing a criminal act'],
    waitingPeriods: ['No waiting period for accidental death', 'Cover for illness starts once the policy is issued after underwriting'],
    claimSteps: ['The nominee informs us with the policy number and death certificate', 'Upload the nominee’s ID and bank details', 'Claims are settled within 30 days of the last document; investigations within 90 days'],
  },
};

const names: Record<Line, string> = { health: 'Health Shield', motor: 'Drive Secure', travel: 'Global Trip', life: 'Term Protect' };

export function seedProductsFor(tenantId: string): ProductSpec[] | null {
  const f = flavour[tenantId];
  if (!f) return null;
  return (['health', 'motor', 'travel', 'life'] as Line[]).map((line) => {
    const c = common[line];
    const extra = f.extra[line];
    return {
      ...c,
      name: `${f.tag} ${names[line]}`,
      baseRate: f.rate,
      features: [...c.features, ...extra],
      exclusions: [...c.exclusions, ...f.strict[line]],
    };
  });
}

/** Policy wording: plain text with numbered sections. The AI service chunks and embeds this for the coverage assistant. */
export function wordingFor(p: ProductSpec, insurer: string) {
  const list = (xs: string[]) => xs.map((x, i) => `  ${i + 1}. ${x}`).join('\n');
  return [
    `${p.name.toUpperCase()} — POLICY WORDING`,
    `Issued by ${insurer}. Demo document with synthetic terms, not a real insurance contract.`,
    '',
    `SECTION 1: WHAT IS COVERED\n${list(p.features)}`,
    '',
    `SECTION 2: WHAT IS NOT COVERED (EXCLUSIONS)\n${list(p.exclusions)}`,
    '',
    `SECTION 3: WAITING PERIODS\n${list(p.waitingPeriods)}`,
    '',
    `SECTION 4: HOW TO MAKE A CLAIM\n${list(p.claimSteps)}`,
    '',
    `SECTION 5: GENERAL CONDITIONS\n${list([
      'The sum insured shown in the schedule is the most we pay in one policy year.',
      'Fraudulent claims are rejected and the policy may be cancelled.',
      'You may cancel within 15 days of receiving the policy for a full refund if no claim was made.',
      'Grievances go to the insurer first, then to the Insurance Ombudsman.',
    ])}`,
  ].join('\n');
}
