import { beforeEach, describe, expect, it } from "vitest";

import { createFakeDb, type FakeTables } from "@/lib/flows/fake-db.test-helper";
import { losesInterest, lossReason } from "./intent";
import { buildReport, parseReportDays, type ReportPerson } from "./lead-report";
import { leadStatus, leadStatusFilter, type LeadProfile } from "./lead-types";
import {
  chooseProperty,
  parseLeadPatch,
  raiseInterest,
  statusPatch,
  trackInbound,
  trackOutbound,
} from "./leads";

const now = new Date("2026-12-31T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();

describe("losesInterest", () => {
  it.each([
    "ya no me interesa",
    "no me interesa, gracias",
    "Ya no estoy buscando",
    "ya compré otra casa",
    "ya encontré",
    "ya no quiero la visita",
    "cancela mi visita por favor",
    "no me interesa el departamento",
    "no estoy interesada",
  ])("understands %s", (text) => expect(losesInterest(text)).toBe(true));

  it.each([
    "gracias",
    "luego te aviso",
    "no",
    "me interesa",
    "no me interesa la cochera",
    "ya no quiero la casa, quiero el departamento",
    "no me interesa la casa pero sí el depa",
    "¿puedo cancelar la visita después?",
    "quiero cambiar la visita, cancela la del sábado y mejor la del lunes",
    "ya no tengo dudas",
  ])("doesn't read it in %s", (text) => expect(losesInterest(text)).toBe(false));

  it("keeps the reason only when there is one", () => {
    expect(lossReason("no me interesa, está muy caro")).toBe("no me interesa, está muy caro");
    expect(lossReason("ya compré otra")).toBe("ya compré otra");
    expect(lossReason("ya no me interesa, gracias")).toBeNull();
  });
});

describe("leadStatus", () => {
  const lead = (patch: Partial<LeadProfile>) =>
    ({ status: "interested", status_manual: false, awaiting_since: null, ...patch }) as LeadProfile;

  it("turns into no reply after 48 hours of silence", () => {
    expect(leadStatus(lead({ awaiting_since: hoursAgo(47) }), now)).toBe("interested");
    expect(leadStatus(lead({ awaiting_since: hoursAgo(49) }), now)).toBe("no_reply");
    expect(leadStatus(lead({ status: "new", awaiting_since: hoursAgo(49) }), now)).toBe("no_reply");
  });

  it("leaves visits, refusals and anything set by hand", () => {
    const awaiting_since = hoursAgo(200);
    expect(leadStatus(lead({ status: "visit_scheduled", awaiting_since }), now)).toBe("visit_scheduled");
    expect(leadStatus(lead({ status: "not_interested", awaiting_since }), now)).toBe("not_interested");
    expect(leadStatus(lead({ status_manual: true, awaiting_since }), now)).toBe("interested");
  });

  it("filters by the same rule", () => {
    const limit = hoursAgo(48);
    expect(leadStatusFilter("no_reply", now)).toBe(
      `status.eq.no_reply,and(status.in.(new,interested),status_manual.is.false,awaiting_since.lt."${limit}")`,
    );
    expect(leadStatusFilter("new", now)).toContain(`and(status.eq.new,awaiting_since.gte."${limit}")`);
    expect(leadStatusFilter("visit_scheduled", now)).toBe("status.eq.visit_scheduled");
  });
});

describe("moving a client along", () => {
  let tables: FakeTables;
  const ref = { accountId: "a", contactId: "c" };
  const lead = () => tables.lead_profiles[0];
  const db = () => createFakeDb(tables) as never;
  beforeEach(() => {
    tables = { lead_profiles: [] };
  });

  it("goes from new to interested to visit, and back when they lose interest", async () => {
    await trackInbound(db(), ref, "hola");
    expect(lead()).toMatchObject({ contact_id: "c", account_id: "a", awaiting_since: null });
    await chooseProperty(db(), ref, "p1");
    expect(lead()).toMatchObject({ status: "interested", property_id: "p1" });
    await raiseInterest(db(), ref, "priority", { property_id: "p1" });
    expect(lead().status).toBe("visit_scheduled");
    await chooseProperty(db(), ref, "p2");
    expect(lead()).toMatchObject({ status: "visit_scheduled", property_id: "p2" });
    await trackInbound(db(), ref, "ya no me interesa, me mudo a Lima");
    expect(lead()).toMatchObject({
      status: "not_interested",
      lost_reason: "ya no me interesa, me mudo a Lima",
    });
    await chooseProperty(db(), ref, "p1");
    expect(lead()).toMatchObject({ status: "interested", lost_reason: null });
  });

  it("never stores a DNI in the reason", async () => {
    await trackInbound(db(), ref, "ya no me interesa, borra mi dni 40302010 de ahí");
    expect(JSON.stringify(tables)).not.toContain("40302010");
  });

  it("counts the wait from the first unanswered message", async () => {
    await trackInbound(db(), ref, "hola");
    await trackOutbound(db(), ref);
    const since = lead().awaiting_since;
    expect(since).toBeTruthy();
    await trackOutbound(db(), ref);
    expect(lead().awaiting_since).toBe(since);
    await trackInbound(db(), ref, "sigo aquí");
    expect(lead().awaiting_since).toBeNull();
  });

  it("respects what a person set until a visit is asked for", () => {
    const manual = { status: "not_interested", status_manual: true } as const;
    expect(statusPatch(manual, "interested")).toEqual({});
    expect(statusPatch({ status: "interested", status_manual: true }, "not_interested")).toEqual({});
    expect(statusPatch(manual, "visit_scheduled")).toMatchObject({
      status: "visit_scheduled",
      status_manual: false,
    });
  });

  it("marks an edit from the panel as set by hand", () => {
    expect(parseLeadPatch({ status: "interested" })).toMatchObject({
      status: "interested",
      status_manual: true,
      lost_reason: null,
    });
    expect(parseLeadPatch({ status: "sold" })).toBeNull();
    expect(parseLeadPatch({ status_manual: false })).toBeNull();
    expect(parseLeadPatch({ awaiting_since: null })).toBeNull();
  });
});

describe("report", () => {
  const person = (contactId: string, patch: Partial<ReportPerson>): ReportPerson => ({
    contactId,
    name: contactId,
    phone: "1",
    property: null,
    status: "new",
    lostReason: null,
    lastWroteAt: "2026-12-30T00:00:00Z",
    ...patch,
  });

  it("counts by status and property, and lists who to call", () => {
    const report = buildReport(
      [
        person("nuevo", {}),
        person("silencio", { status: "no_reply", property: "Casa" }),
        person("tibio", { status: "interested", property: "Casa" }),
        person("reciente", { status: "interested", property: "Depa", lastWroteAt: "2026-12-31T00:00:00Z" }),
        person("visita", { status: "visit_scheduled", property: "Casa" }),
        person("fuera", { status: "not_interested", lostReason: "muy caro" }),
      ],
      new Date("2026-12-24"),
      now,
    );
    expect(report.total).toBe(6);
    expect(report.byStatus).toEqual({ new: 1, interested: 2, visit_scheduled: 1, not_interested: 1, no_reply: 1 });
    expect(report.byProperty).toEqual([
      { property: "Casa", count: 3 },
      { property: "Depa", count: 1 },
      { property: null, count: 2 },
    ]);
    expect(report.toCall.map((p) => p.contactId)).toEqual(["reciente", "tibio", "silencio", "nuevo"]);
    expect(report.lostReasons).toEqual([{ reason: "muy caro", contactId: "fuera", name: "fuera" }]);
  });

  it("takes only a week or a month", () => {
    expect(parseReportDays("7")).toBe(7);
    expect(parseReportDays(30)).toBe(30);
    expect(parseReportDays("365")).toBeNull();
    expect(parseReportDays(null)).toBeNull();
  });
});
