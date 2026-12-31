import type { SupabaseClient } from "@supabase/supabase-js";

import { LEAD_STATUSES, leadStatus, type LeadProfile, type LeadStatus } from "./lead-types";

export const REPORT_DAYS = [7, 30] as const;
export type ReportDays = (typeof REPORT_DAYS)[number];

export function parseReportDays(raw: unknown): ReportDays | null {
  return REPORT_DAYS.find((days) => String(days) === String(raw)) ?? null;
}

export interface ReportPerson {
  contactId: string;
  name: string | null;
  phone: string | null;
  property: string | null;
  status: LeadStatus;
  lostReason: string | null;
  lastWroteAt: string;
}

export interface LeadReport {
  from: string;
  to: string;
  total: number;
  byStatus: Record<LeadStatus, number>;
  /** `property: null` is whoever hasn't picked one. */
  byProperty: { property: string | null; count: number }[];
  lostReasons: { reason: string; contactId: string; name: string | null }[];
  toCall: ReportPerson[];
}

/** Who is worth a call, warmest first. Visits have their own page. */
const CALL_ORDER: LeadStatus[] = ["interested", "no_reply", "new"];

export function buildReport(people: ReportPerson[], from: Date, to: Date): LeadReport {
  const byStatus = Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0])) as Record<LeadStatus, number>;
  const properties = new Map<string | null, number>();
  for (const person of people) {
    byStatus[person.status] += 1;
    properties.set(person.property, (properties.get(person.property) ?? 0) + 1);
  }
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    total: people.length,
    byStatus,
    byProperty: [...properties]
      .map(([property, count]) => ({ property, count }))
      .sort((a, b) => Number(a.property === null) - Number(b.property === null) || b.count - a.count),
    lostReasons: people.flatMap((p) =>
      p.status === "not_interested" && p.lostReason
        ? [{ reason: p.lostReason, contactId: p.contactId, name: p.name }]
        : [],
    ),
    toCall: people
      .filter((p) => CALL_ORDER.includes(p.status))
      .sort(
        (a, b) =>
          CALL_ORDER.indexOf(a.status) - CALL_ORDER.indexOf(b.status) ||
          b.lastWroteAt.localeCompare(a.lastWroteAt),
      ),
  };
}

const PAGE = 1000;
const IDS_PER_QUERY = 100;

type Rows<T> = PromiseLike<{ data: unknown; error: { message: string } | null }> & { _row?: T };

async function allPages<T>(page: (from: number, to: number) => Rows<T>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE - 1);
    if (error) throw new Error(`lead report failed: ${error.message}`);
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE) return rows;
  }
}

async function byIds<T>(ids: string[], query: (ids: string[]) => Rows<T>): Promise<T[]> {
  const chunks = Array.from({ length: Math.ceil(ids.length / IDS_PER_QUERY) }, (_, i) =>
    ids.slice(i * IDS_PER_QUERY, (i + 1) * IDS_PER_QUERY),
  );
  const results = await Promise.all(chunks.map((chunk) => query(chunk)));
  return results.flatMap(({ data, error }) => {
    if (error) throw new Error(`lead report failed: ${error.message}`);
    return (data ?? []) as T[];
  });
}

/** Everyone who wrote since `from`, with where they stand today. */
export async function loadReportPeople(
  db: SupabaseClient,
  accountId: string,
  from: Date,
  now: Date = new Date(),
): Promise<ReportPerson[]> {
  const conversations = await allPages<{ contact_id: string; last_inbound_at: string }>((a, b) =>
    db
      .from("conversations")
      .select("contact_id, last_inbound_at")
      .eq("account_id", accountId)
      .gte("last_inbound_at", from.toISOString())
      .order("id")
      .range(a, b),
  );
  const lastWrote = new Map<string, string>();
  for (const c of conversations) {
    const known = lastWrote.get(c.contact_id);
    if (!known || known < c.last_inbound_at) lastWrote.set(c.contact_id, c.last_inbound_at);
  }
  const ids = [...lastWrote.keys()];
  const [contacts, leads, properties] = await Promise.all([
    byIds<{ id: string; name: string | null; phone: string | null }>(ids, (some) =>
      db.from("contacts").select("id, name, phone").eq("account_id", accountId).in("id", some),
    ),
    byIds<LeadProfile>(ids, (some) =>
      db
        .from("lead_profiles")
        .select("contact_id, full_name, property_id, status, status_manual, lost_reason, awaiting_since")
        .eq("account_id", accountId)
        .in("contact_id", some),
    ),
    allPages<{ id: string; name: string }>((a, b) =>
      db.from("properties").select("id, name").eq("account_id", accountId).order("id").range(a, b),
    ),
  ]);
  const leadOf = new Map(leads.map((lead) => [lead.contact_id, lead]));
  const nameOf = new Map(properties.map((p) => [p.id, p.name]));
  return contacts.map((contact) => {
    const lead = leadOf.get(contact.id);
    return {
      contactId: contact.id,
      name: lead?.full_name || contact.name,
      phone: contact.phone,
      property: (lead?.property_id && nameOf.get(lead.property_id)) || null,
      status: lead ? leadStatus(lead, now) : "new",
      lostReason: lead?.lost_reason ?? null,
      lastWroteAt: lastWrote.get(contact.id)!,
    };
  });
}

export function reportStart(days: ReportDays, now: Date): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}
