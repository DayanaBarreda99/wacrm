import type { SupabaseClient } from "@supabase/supabase-js";

import { encrypt } from "@/lib/whatsapp/encryption";
import { isValidDni, maskDni } from "./dni";
import { lossReason, losesInterest } from "./intent";
import {
  LEAD_INTERESTS,
  LEAD_STATUSES,
  isDniExpired,
  type LeadInterest,
  type LeadProfile,
  type LeadStatus,
  type Visit,
} from "./lead-types";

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

/**
 * What the bot writes to move a client along; empty when it must not. A
 * status set by hand stays until the client asks for a visit, and browsing
 * again doesn't undo a visit already asked for.
 */
export function statusPatch(
  lead: Pick<LeadProfile, "status" | "status_manual"> | null,
  next: LeadStatus,
  reason: string | null = null,
): Partial<LeadProfile> {
  const current = lead?.status ?? "new";
  if (lead?.status_manual && next !== "visit_scheduled") return {};
  if (next === "interested" && current === "visit_scheduled") return {};
  if (next === current && !lead?.status_manual && !reason) return {};
  return {
    status: next,
    status_manual: false,
    status_changed_at: new Date().toISOString(),
    lost_reason: next === "not_interested" ? reason : null,
  };
}

/** The client picked a property. */
export async function chooseProperty(
  db: SupabaseClient,
  ref: LeadRef,
  propertyId: string,
): Promise<void> {
  const patch = statusPatch(await loadLead(db, ref), "interested");
  await saveLead(db, ref, { ...patch, property_id: propertyId });
}

/**
 * Whoever writes gets a record, and is no longer keeping us waiting. Runs
 * before the bot answers. Best effort: it must not cost them their reply.
 */
export async function trackInbound(
  db: SupabaseClient,
  ref: LeadRef,
  text: string | null,
): Promise<void> {
  try {
    const patch =
      text && losesInterest(text)
        ? statusPatch(await loadLead(db, ref), "not_interested", lossReason(maskDni(text)))
        : {};
    await saveLead(db, ref, { ...patch, awaiting_since: null });
  } catch (err) {
    console.error("[leads] inbound not tracked:", err instanceof Error ? err.message : err);
  }
}

/** We wrote: the wait starts at our first unanswered message. Best effort. */
export async function trackOutbound(db: SupabaseClient, ref: LeadRef): Promise<void> {
  try {
    const { error } = await db
      .from("lead_profiles")
      .update({ awaiting_since: new Date().toISOString() })
      .eq("contact_id", ref.contactId)
      .eq("account_id", ref.accountId)
      .is("awaiting_since", null);
    check(error, "trackOutbound");
  } catch (err) {
    console.error("[leads] outbound not tracked:", err instanceof Error ? err.message : err);
  }
}

/** The bot only ever raises the interest; an advisor may lower it. */
export async function raiseInterest(
  db: SupabaseClient,
  ref: LeadRef,
  interest: LeadInterest,
  patch: Partial<LeadProfile> = {},
): Promise<void> {
  const lead = await loadLead(db, ref);
  const current = lead?.interest ?? "explorer";
  const higher = LEAD_INTERESTS.indexOf(interest) > LEAD_INTERESTS.indexOf(current);
  await saveLead(db, ref, {
    ...patch,
    ...statusPatch(lead, interest === "priority" ? "visit_scheduled" : "interested"),
    interest: higher ? interest : current,
  });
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

/**
 * A DNI the client wrote without tapping the consent button: sending it is
 * the consent. `question` is what they were answering; without one, an
 * earlier consent stays as it was and otherwise `fallbackText` is recorded.
 */
export async function saveDniWithConsent(
  db: SupabaseClient,
  ref: LeadRef,
  dni: string,
  { question, fallbackText }: { question: string | null; fallbackText: string },
): Promise<void> {
  if (question || !(await loadLead(db, ref))?.consent_at) {
    await saveLead(db, ref, { consent_at: new Date().toISOString(), consent_text: question ?? fallbackText });
  }
  await saveDni(db, ref, dni);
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

/** Contacts of the account whose DNI is past its retention time. */
export async function listExpiredDni(
  db: SupabaseClient,
  accountId: string,
  now: Date = new Date(),
): Promise<string[]> {
  const { data: leads, error } = await db
    .from("lead_profiles")
    .select("contact_id, dni_saved_at")
    .eq("account_id", accountId)
    .not("dni_saved_at", "is", null);
  check(error, "listExpiredDni leads");
  const old = ((leads ?? []) as Pick<LeadProfile, "contact_id" | "dni_saved_at">[]).filter((lead) =>
    isDniExpired(lead, [], now),
  );
  if (old.length === 0) return [];
  const { data: visits, error: visitsError } = await db
    .from("visits")
    .select("contact_id, status")
    .eq("account_id", accountId);
  check(visitsError, "listExpiredDni visits");
  const all = (visits ?? []) as Pick<Visit, "contact_id" | "status">[];
  return old
    .filter((lead) => isDniExpired(lead, all.filter((v) => v.contact_id === lead.contact_id), now))
    .map((lead) => lead.contact_id);
}

const TEXT_FIELDS = ["full_name", "looking_for", "zone", "budget", "lost_reason"] as const;
const MAX_FIELD = 300;

/** The fields an advisor may edit by hand. Consent and DNI are never among them. */
export function parseLeadPatch(raw: unknown): Partial<LeadProfile> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if ((TEXT_FIELDS as readonly string[]).includes(key)) {
      if (value !== null && typeof value !== "string") return null;
      const text = maskDni(value?.trim() ?? "");
      if (text.length > MAX_FIELD) return null;
      patch[key] = text || null;
    } else if (key === "property_id") {
      if (value !== null && typeof value !== "string") return null;
      patch[key] = value || null;
    } else if (key === "interest" && (LEAD_INTERESTS as readonly unknown[]).includes(value)) {
      patch[key] = value;
    } else if (key === "status" && (LEAD_STATUSES as readonly unknown[]).includes(value)) {
      patch.status = value;
      patch.status_manual = true;
      patch.status_changed_at = new Date().toISOString();
      if (value !== "not_interested") patch.lost_reason = null;
    } else {
      return null;
    }
  }
  return Object.keys(patch).length > 0 ? (patch as Partial<LeadProfile>) : null;
}
