export const LEAD_INTERESTS = ["explorer", "interested", "priority"] as const;
export type LeadInterest = (typeof LEAD_INTERESTS)[number];

export const CREDIT_STATUSES = ["pending", "in_review", "favorable", "unfavorable"] as const;
export type CreditStatus = (typeof CREDIT_STATUSES)[number];

export const VISIT_STATUSES = ["pending", "confirmed", "done", "cancelled"] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

/** Row of `lead_profiles` (migration 076). */
export interface LeadProfile {
  contact_id: string;
  account_id: string;
  full_name: string | null;
  property_id: string | null;
  looking_for: string | null;
  zone: string | null;
  budget: string | null;
  interest: LeadInterest;
  credit_status: CreditStatus;
  consent_at: string | null;
  consent_text: string | null;
  dni_last4: string | null;
  dni_saved_at: string | null;
}

/** Row of `visits` (migration 076). */
export interface Visit {
  id: string;
  account_id: string;
  contact_id: string;
  conversation_id: string | null;
  property_id: string | null;
  requested_text: string;
  scheduled_at: string | null;
  status: VisitStatus;
  created_at: string;
}

/** Provisional: a DNI with no visit behind it is kept this long. */
export const DNI_RETENTION_DAYS = 90;

/** A DNI nobody needed: old, and with no visit that went ahead. */
export function isDniExpired(
  lead: Pick<LeadProfile, "dni_saved_at">,
  visits: Pick<Visit, "status">[],
  now: Date = new Date(),
): boolean {
  if (!lead.dni_saved_at || visits.some((v) => v.status !== "cancelled")) return false;
  const age = now.getTime() - Date.parse(lead.dni_saved_at);
  return age > DNI_RETENTION_DAYS * 24 * 60 * 60 * 1000;
}
