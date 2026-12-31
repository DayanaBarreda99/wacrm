export const LEAD_INTERESTS = ["explorer", "interested", "priority"] as const;
export type LeadInterest = (typeof LEAD_INTERESTS)[number];

export const VISIT_STATUSES = ["pending", "confirmed", "done", "cancelled"] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

export const LEAD_STATUSES = [
  "new",
  "interested",
  "visit_scheduled",
  "not_interested",
  "no_reply",
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** Row of `lead_profiles` (migrations 076 and 079). */
export interface LeadProfile {
  contact_id: string;
  account_id: string;
  full_name: string | null;
  property_id: string | null;
  looking_for: string | null;
  zone: string | null;
  budget: string | null;
  interest: LeadInterest;
  consent_at: string | null;
  consent_text: string | null;
  dni_last4: string | null;
  dni_saved_at: string | null;
  status: LeadStatus;
  /** Set by hand: only a new visit request moves it. */
  status_manual: boolean;
  lost_reason: string | null;
  status_changed_at: string;
  /** Our first message the client hasn't answered. */
  awaiting_since: string | null;
}

/** Silence that turns a new or interested client into "no reply". */
export const NO_REPLY_HOURS = 48;

const silentBefore = (now: Date) => new Date(now.getTime() - NO_REPLY_HOURS * 60 * 60 * 1000);

/** The status to show: what is stored, or "no reply" after a long silence. */
export function leadStatus(
  lead: Pick<LeadProfile, "status" | "status_manual" | "awaiting_since">,
  now: Date = new Date(),
): LeadStatus {
  const canGoSilent = !lead.status_manual && (lead.status === "new" || lead.status === "interested");
  const silent = !!lead.awaiting_since && Date.parse(lead.awaiting_since) < silentBefore(now).getTime();
  return canGoSilent && silent ? "no_reply" : lead.status;
}

/** `leadStatus` as a PostgREST `or` filter on `lead_profiles`. */
export function leadStatusFilter(status: LeadStatus, now: Date = new Date()): string {
  const limit = silentBefore(now).toISOString();
  if (status === "no_reply") {
    return `status.eq.no_reply,and(status.in.(new,interested),status_manual.is.false,awaiting_since.lt."${limit}")`;
  }
  if (status === "new" || status === "interested") {
    return ["status_manual.is.true", "awaiting_since.is.null", `awaiting_since.gte."${limit}"`]
      .map((rule) => `and(status.eq.${status},${rule})`)
      .join(",");
  }
  return `status.eq.${status}`;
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
