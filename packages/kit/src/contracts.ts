import { z } from 'zod';

/**
 * Event contracts: the single source of truth for every message on the bus.
 * Producers validate before writing to the outbox; consumers get typed payloads.
 * contracts/events/*.json is generated from these schemas (npm run contracts).
 */
export const Line = z.enum(['health', 'motor', 'travel', 'life']);
export type Line = z.infer<typeof Line>;

/** What a document is, as the customer labelled it when uploading. */
export const DocCategory = z.enum([
  'id_proof', 'address_proof', 'medical_report', 'income_proof', 'vehicle_rc', 'vehicle_photo', 'driving_licence',
  'passport', 'travel_itinerary', 'claim_evidence', 'damage_photo', 'repair_estimate', 'discharge_summary', 'policy_schedule', 'other',
]);
export type DocCategory = z.infer<typeof DocCategory>;

export const Events = {
  'tenant.created': z.object({ tenantId: z.string(), name: z.string(), kind: z.enum(['insurer', 'platform']) }),
  'user.registered': z.object({ userId: z.string(), tenantId: z.string(), role: z.string(), email: z.string(), name: z.string() }),
  'product.published': z.object({ productId: z.string(), tenantId: z.string(), line: Line, name: z.string(), version: z.number() }),
  'payment.succeeded': z.object({
    paymentId: z.string(), reference: z.string(), purpose: z.enum(['premium', 'payout']),
    amount: z.number(), customerId: z.string(), tenantId: z.string(),
  }),
  'payment.failed': z.object({ paymentId: z.string(), reference: z.string(), reason: z.string() }),
  'policy.issued': z.object({
    policyId: z.string(), policyNumber: z.string(), tenantId: z.string(), insurerName: z.string(),
    customerId: z.string(), customerName: z.string(), customerEmail: z.string(),
    productId: z.string(), productName: z.string(), line: Line,
    premium: z.number(), sumInsured: z.number(), startDate: z.string(), endDate: z.string(),
    wording: z.string(),
  }),
  'claim.submitted': z.object({
    claimId: z.string(), claimNumber: z.string(), policyId: z.string(), tenantId: z.string(), customerId: z.string(),
    line: Line, amountClaimed: z.number(), incidentDate: z.string(), description: z.string(),
    documentIds: z.array(z.string()), policyStartDate: z.string(), sumInsured: z.number(),
  }),
  'claim.status_changed': z.object({
    claimId: z.string(), claimNumber: z.string(), tenantId: z.string(), customerId: z.string(),
    from: z.string(), to: z.string(),
  }),
  'claim.decided': z.object({
    claimId: z.string(), claimNumber: z.string(), tenantId: z.string(), customerId: z.string(),
    decision: z.enum(['APPROVED', 'REJECTED', 'INFO_REQUESTED']), amountApproved: z.number(), note: z.string(), decidedBy: z.string(),
  }),
  'document.uploaded': z.object({
    documentId: z.string(), ownerId: z.string(), tenantId: z.string().nullable(),
    category: DocCategory, filename: z.string(), mimeType: z.string(), sha256: z.string(),
    reference: z.string().nullable(),
  }),
  'document.checked': z.object({
    documentId: z.string(), ownerId: z.string(), category: DocCategory, detected: z.string(), match: z.boolean(),
    confidence: z.number(), note: z.string(), model: z.string(),
  }),
  'kyc.submitted': z.object({ userId: z.string(), idType: z.string(), documentIds: z.array(z.string()) }),
  'kyc.decided': z.object({ userId: z.string(), status: z.enum(['VERIFIED', 'REJECTED']), note: z.string(), decidedBy: z.string() }),
  'application.submitted': z.object({
    policyId: z.string(), number: z.string(), tenantId: z.string(), customerId: z.string(), customerName: z.string(), line: Line,
    productName: z.string(), premium: z.number(), sumInsured: z.number(), documentIds: z.array(z.string()),
    declarations: z.record(z.string(), z.unknown()), signals: z.array(z.string()), route: z.enum(['auto', 'manual']),
  }),
  'application.decided': z.object({
    policyId: z.string(), number: z.string(), tenantId: z.string(), customerId: z.string(),
    decision: z.enum(['APPROVED', 'REJECTED', 'INFO_REQUESTED']), premium: z.number(), loadingPercent: z.number(),
    note: z.string(), decidedBy: z.string(),
  }),
  'document.extracted': z.object({
    documentId: z.string(), fields: z.record(z.string(), z.unknown()), confidence: z.number(), model: z.string(),
  }),
  'ai.claim_scored': z.object({
    claimId: z.string(), tenantId: z.string(), score: z.number(), band: z.enum(['low', 'medium', 'high']),
    reasons: z.array(z.string()), summary: z.string(), model: z.string(),
  }),
} as const;

export type EventType = keyof typeof Events;
export type EventPayload<T extends EventType> = z.infer<(typeof Events)[T]>;

export interface EventMeta {
  eventId: string;
  type: EventType;
  occurredAt: string;
  source: string;
  correlationId: string;
  tenantId: string | null;
}

export interface Envelope<T extends EventType = EventType> {
  meta: EventMeta;
  data: EventPayload<T>;
}

export const EVENT_TYPES = Object.keys(Events) as EventType[];
