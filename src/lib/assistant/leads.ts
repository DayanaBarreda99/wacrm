import type { SupabaseClient } from "@supabase/supabase-js";

import { encrypt } from "@/lib/whatsapp/encryption";
import { isValidDni } from "./dni";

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

export interface LeadRef {
  accountId: string;
  contactId: string;
}

function check(error: { message: string } | null, what: string): void {
  if (error) throw new Error(`${what} failed: ${error.message}`);
}

export async function loadLead(db: SupabaseClient, ref: LeadRef): Promise<LeadProfile | null> {
  const { data, error } = await db
    .from("lead_profiles")
    .select("*")
    .eq("contact_id", ref.contactId)
    .eq("account_id", ref.accountId)
    .maybeSingle();
  check(error, "loadLead");
  return (data as LeadProfile | null) ?? null;
}

export async function saveLead(
  db: SupabaseClient,
  ref: LeadRef,
  patch: Partial<Omit<LeadProfile, "contact_id" | "account_id">>,
): Promise<void> {
  const { error } = await db
    .from("lead_profiles")
    .upsert(
      { contact_id: ref.contactId, account_id: ref.accountId, ...patch },
      { onConflict: "contact_id" },
    );
  check(error, "saveLead");
}

/** The bot only ever raises the interest; an advisor may lower it. */
export async function raiseInterest(
  db: SupabaseClient,
  ref: LeadRef,
  interest: LeadInterest,
  patch: Partial<LeadProfile> = {},
): Promise<void> {
  const current = (await loadLead(db, ref))?.interest ?? "explorer";
  const higher = LEAD_INTERESTS.indexOf(interest) > LEAD_INTERESTS.indexOf(current);
  await saveLead(db, ref, { ...patch, interest: higher ? interest : current });
}

/** Refuses a number that is not a DNI, and any DNI without prior consent. */
export async function saveDni(db: SupabaseClient, ref: LeadRef, dni: string): Promise<void> {
  if (!isValidDni(dni)) throw new Error("saveDni: invalid number");
  if (!(await loadLead(db, ref))?.consent_at) throw new Error("saveDni: consent missing");
  const now = new Date().toISOString();
  const { error } = await db.from("contact_dni").upsert(
    {
      contact_id: ref.contactId,
      account_id: ref.accountId,
      dni_encrypted: encrypt(dni),
      created_at: now,
    },
    { onConflict: "contact_id" },
  );
  check(error, "saveDni");
  await saveLead(db, ref, { dni_last4: dni.slice(-4), dni_saved_at: now });
}

export async function requestVisit(
  db: SupabaseClient,
  args: LeadRef & {
    conversationId: string | null;
    flowRunId: string;
    propertyId: string | null;
    requestedText: string;
  },
): Promise<void> {
  const { error } = await db.from("visits").upsert(
    {
      account_id: args.accountId,
      contact_id: args.contactId,
      conversation_id: args.conversationId,
      property_id: args.propertyId,
      flow_run_id: args.flowRunId,
      requested_text: args.requestedText.slice(0, 300),
    },
    { onConflict: "flow_run_id", ignoreDuplicates: true },
  );
  check(error, "requestVisit");
  await raiseInterest(db, args, "priority", { property_id: args.propertyId });
}

export type AlertType = "visit_requested" | "human_requested";

/**
 * Put an alert in the panel of the assigned advisor, or of everyone who can
 * answer when nobody is assigned. Never carries what the customer wrote.
 * Best effort: a failed alert must not cost the customer their reply.
 */
export async function alertAdvisors(
  db: SupabaseClient,
  args: LeadRef & { conversationId: string | null; type: AlertType },
): Promise<void> {
  try {
    const { data: conversation } = await db
      .from("conversations")
      .select("assigned_agent_id")
      .eq("id", args.conversationId)
      .maybeSingle();
    const assigned = (conversation as { assigned_agent_id: string | null } | null)?.assigned_agent_id;
    let recipients = assigned ? [assigned] : [];
    if (!assigned) {
      const { data: members, error } = await db
        .from("profiles")
        .select("user_id")
        .eq("account_id", args.accountId)
        .in("account_role", ["owner", "admin", "agent"]);
      check(error, "alertAdvisors members");
      recipients = ((members ?? []) as { user_id: string }[]).map((m) => m.user_id);
    }
    if (recipients.length === 0) return;
    const { error } = await db.from("notifications").insert(
      recipients.map((user_id) => ({
        account_id: args.accountId,
        user_id,
        type: args.type,
        conversation_id: args.conversationId,
        contact_id: args.contactId,
        // English in the database, translated on screen (see notification-text.ts).
        title: args.type === "visit_requested" ? "Visit requested" : "A customer needs an advisor",
      })),
    );
    check(error, "alertAdvisors insert");
  } catch (err) {
    console.error("[assistant] alert failed:", err instanceof Error ? err.message : err);
  }
}
