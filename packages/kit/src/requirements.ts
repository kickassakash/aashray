import type { DocCategory, Line } from './contracts.ts';

/**
 * What a customer must provide before an insurer will issue a policy, per line.
 * Mirrors real Indian practice: KYC once, then line-specific proposal forms and documents.
 * The web app renders the application form from this; the policy service validates against it.
 */
export interface DocRequirement {
  key: string;
  label: string;
  category: DocCategory;
  min: number;
  hint: string;
  accept: string;
}

export interface FieldRequirement {
  key: string;
  label: string;
  type: 'number' | 'text' | 'date' | 'select' | 'boolean' | 'multi';
  required: boolean;
  options?: string[];
  hint?: string;
}

const IMG_PDF = 'image/png,image/jpeg,image/webp,application/pdf,text/plain';
const IMG = 'image/png,image/jpeg,image/webp';

const HEALTH_FIELDS: FieldRequirement[] = [
  { key: 'heightCm', label: 'Height (cm)', type: 'number', required: true },
  { key: 'weightKg', label: 'Weight (kg)', type: 'number', required: true },
  { key: 'conditions', label: 'Existing conditions', type: 'multi', required: false, options: ['Diabetes', 'High blood pressure', 'Heart disease', 'Asthma', 'Thyroid', 'Cancer (past or present)', 'Kidney disease'], hint: 'Declare everything: undeclared conditions are a common reason claims are refused.' },
  { key: 'medications', label: 'Regular medication, if any', type: 'text', required: false },
  { key: 'hospitalisedLast3y', label: 'Admitted to hospital in the last 3 years', type: 'boolean', required: true },
  { key: 'tobacco', label: 'Uses tobacco in any form', type: 'boolean', required: true },
];

export const REQUIREMENTS: Record<Line, { documents: DocRequirement[]; fields: FieldRequirement[] }> = {
  health: {
    documents: [
      { key: 'medical', label: 'Recent medical reports', category: 'medical_report', min: 0, hint: 'Required if you declare a condition or are over 45: blood sugar, lipid profile or a doctor’s letter.', accept: IMG_PDF },
    ],
    fields: [
      ...HEALTH_FIELDS,
      { key: 'members', label: 'Names and ages of people covered', type: 'text', required: true, hint: 'For example: Priya 34, Arjun 36, Meera 3' },
    ],
  },
  life: {
    documents: [
      { key: 'income', label: 'Income proof', category: 'income_proof', min: 1, hint: 'Last 3 salary slips or the latest income tax return. Cover is limited to 25 times your yearly income.', accept: IMG_PDF },
      { key: 'medical', label: 'Medical reports', category: 'medical_report', min: 0, hint: 'Needed for cover above ₹1 crore, age over 45, or any declared condition.', accept: IMG_PDF },
    ],
    fields: [
      ...HEALTH_FIELDS,
      { key: 'occupation', label: 'Occupation', type: 'select', required: true, options: ['Salaried', 'Self-employed', 'Business owner', 'Professional (doctor, lawyer, CA)', 'Homemaker', 'Student'] },
      { key: 'annualIncome', label: 'Yearly income (₹)', type: 'number', required: true },
      { key: 'nomineeName', label: 'Nominee full name', type: 'text', required: true },
      { key: 'nomineeRelation', label: 'Nominee relationship', type: 'select', required: true, options: ['Spouse', 'Child', 'Parent', 'Sibling'] },
      { key: 'nomineeDob', label: 'Nominee date of birth', type: 'date', required: true },
    ],
  },
  motor: {
    documents: [
      { key: 'rc', label: 'Registration certificate (RC / blue book)', category: 'vehicle_rc', min: 1, hint: 'Both sides of the RC, or the page with the owner and vehicle details.', accept: IMG_PDF },
      { key: 'photos', label: 'Photos of the car', category: 'vehicle_photo', min: 4, hint: 'Front, back, left and right in daylight, with the number plate visible. Existing damage is excluded from cover.', accept: IMG },
      { key: 'licence', label: 'Driving licence', category: 'driving_licence', min: 1, hint: 'Of the main driver.', accept: IMG_PDF },
    ],
    fields: [
      { key: 'registrationNumber', label: 'Registration number', type: 'text', required: true, hint: 'For example: MH 12 AB 1234' },
      { key: 'make', label: 'Make and model', type: 'text', required: true, hint: 'For example: Maruti Swift VXi' },
      { key: 'year', label: 'Year of manufacture', type: 'number', required: true },
      { key: 'fuel', label: 'Fuel', type: 'select', required: true, options: ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid'] },
      { key: 'claimsLast3y', label: 'Claims in the last 3 years', type: 'number', required: true },
      { key: 'existingDamage', label: 'Any existing damage', type: 'text', required: false, hint: 'Describe scratches or dents so they are on record.' },
    ],
  },
  travel: {
    documents: [
      { key: 'passport', label: 'Passport (photo page)', category: 'passport', min: 1, hint: 'Of each traveller.', accept: IMG_PDF },
      { key: 'itinerary', label: 'Tickets or itinerary', category: 'travel_itinerary', min: 0, hint: 'Optional, but speeds up trip-cancellation claims.', accept: IMG_PDF },
    ],
    fields: [
      { key: 'destinations', label: 'Countries you will visit', type: 'text', required: true },
      { key: 'tripStart', label: 'Trip start date', type: 'date', required: true },
      { key: 'conditions', label: 'Existing conditions of any traveller', type: 'multi', required: false, options: ['Diabetes', 'High blood pressure', 'Heart disease', 'Asthma', 'Pregnancy'] },
    ],
  },
};

/** Documents a claim needs, per line. */
export const CLAIM_REQUIREMENTS: Record<Line, DocRequirement[]> = {
  health: [
    { key: 'bills', label: 'Final hospital bill', category: 'claim_evidence', min: 1, hint: 'Itemised bill with the hospital’s stamp.', accept: IMG_PDF },
    { key: 'discharge', label: 'Discharge summary', category: 'discharge_summary', min: 0, hint: 'Needed for in-patient claims.', accept: IMG_PDF },
  ],
  motor: [
    { key: 'damage', label: 'Photos of the damage', category: 'damage_photo', min: 2, hint: 'Close-up and wide shots, number plate visible in one.', accept: IMG },
    { key: 'estimate', label: 'Repair estimate or garage invoice', category: 'repair_estimate', min: 1, hint: 'From a network or any registered garage.', accept: IMG_PDF },
  ],
  travel: [
    { key: 'bills', label: 'Medical bills or receipts', category: 'claim_evidence', min: 1, hint: 'Amounts in any currency; we convert on the bill date.', accept: IMG_PDF },
    { key: 'proof', label: 'Boarding pass or police report', category: 'travel_itinerary', min: 0, hint: 'As relevant to the claim.', accept: IMG_PDF },
  ],
  life: [
    { key: 'certificate', label: 'Death certificate', category: 'claim_evidence', min: 1, hint: 'Issued by the municipal authority.', accept: IMG_PDF },
    { key: 'nominee', label: 'Nominee ID proof', category: 'id_proof', min: 1, hint: 'Of the person receiving the payout.', accept: IMG_PDF },
  ],
};

export const KYC_ID_TYPES = ['Aadhaar', 'PAN', 'Passport', 'Voter ID', 'Driving licence'] as const;
