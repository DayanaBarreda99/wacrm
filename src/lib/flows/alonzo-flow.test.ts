import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FakeTables } from "./fake-db.test-helper";

type Sent = { kind: string; text: string; options?: { id: string; title: string }[]; link?: string };

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  failing: new Set<string>(),
  sent: [] as Sent[],
  mediaFails: false,
  asked: 0,
  answer: { kind: "off" } as { kind: string; text?: string },
}));

vi.mock("./admin-client", async () => {
  const { createFakeDb } = await import("./fake-db.test-helper");
  return { supabaseAdmin: () => createFakeDb(h.tables as FakeTables, h.failing) };
});

vi.mock("./meta-send", () => {
  const done = async () => ({ whatsapp_message_id: `wamid.${h.sent.length}` });
  return {
    engineSendText: (a: { text: string }) => (h.sent.push({ kind: "text", text: a.text }), done()),
    engineSendMedia: (a: { kind: string; caption?: string; link: string }) => {
      if (h.mediaFails) return Promise.reject(new Error("meta down"));
      h.sent.push({ kind: a.kind, text: a.caption ?? "", link: a.link });
      return done();
    },
    engineSendInteractiveButtons: (a: { bodyText: string; buttons: { id: string; title: string }[] }) => (
      h.sent.push({ kind: "buttons", text: a.bodyText, options: a.buttons }), done()
    ),
    engineSendInteractiveList: (a: { bodyText: string }) => (
      h.sent.push({ kind: "list", text: a.bodyText }), done()
    ),
  };
});

vi.mock("@/lib/ai/side-question", () => ({ answerSideQuestion: async () => (h.asked++, h.answer) }));

import { decrypt } from "@/lib/whatsapp/encryption";
import { redactInbound } from "@/lib/whatsapp/redact-inbound";
import { CONSENT_TEXT } from "./alonzo-template";
import { dispatchInboundToFlows, isAwaitingDni } from "./engine";
import { getFlowTemplate } from "./templates";
import { validateFlowForActivation } from "./validate";

const TEMPLATE = getFlowTemplate("alonzo")!;
// Not the "12345678" the bot itself gives as an example.
const FAKE_DNI = "40302010";
const FLOW = { ...TEMPLATE, trigger_config: { ...TEMPLATE.trigger_config } };
let seq = 0;

function reset() {
  h.sent.length = 0;
  h.failing.clear();
  h.mediaFails = false;
  h.asked = 0;
  h.answer = { kind: "off" };
  h.tables = {
    flows: [
      {
        id: "flow", account_id: "acct", user_id: "owner", status: "active",
        trigger_type: TEMPLATE.trigger_type, trigger_config: TEMPLATE.trigger_config,
        entry_node_id: TEMPLATE.entry_node_id, fallback_policy: TEMPLATE.fallback_policy,
        created_at: "2026-01-01",
      },
    ],
    flow_nodes: TEMPLATE.nodes.map((n) => ({ flow_id: "flow", ...n })),
    conversations: [{ id: "conv", account_id: "acct", assigned_agent_id: null, ai_autoreply_disabled: false }],
    profiles: [
      { user_id: "owner", account_id: "acct", account_role: "owner" },
      { user_id: "advisor", account_id: "acct", account_role: "agent" },
      { user_id: "reader", account_id: "acct", account_role: "viewer" },
      { user_id: "stranger", account_id: "other", account_role: "owner" },
    ],
    properties: [
      listing("p-house", "house", "Casa de prueba"),
      listing("p-flat", "apartment", "Depa de prueba"),
    ],
  };
}

function listing(id: string, kind: string, name: string) {
  return {
    id, kind, name, account_id: "acct", zone: "Zona", price: 1000, currency: "PEN",
    photo_url: `/${id}.jpg`, pdf_url: `/${id}.pdf`, status: "available",
  };
}

/** Same path as the webhook: redact first, then hand to the runner. */
async function say(text: string, ad?: { headline: string }) {
  const message = { type: "text", text: { body: text } };
  const { dni } = await redactInbound(message, () => isAwaitingDni("acct", "ct"));
  return dispatch({
    kind: "text", text: message.text.body, ...(dni ? { dni } : {}), meta_message_id: `m${(seq += 1)}`,
  }, ad);
}

function tap(title: string) {
  const option = h.sent.at(-1)?.options?.find((o) => o.title === title);
  if (!option) throw new Error(`no button "${title}" in ${JSON.stringify(h.sent.at(-1))}`);
  return dispatch({ kind: "interactive_reply", reply_id: option.id, reply_title: title, meta_message_id: `m${(seq += 1)}` });
}

function dispatch(message: Parameters<typeof dispatchInboundToFlows>[0]["message"], ad?: { headline: string }) {
  return dispatchInboundToFlows({
    accountId: "acct", userId: "owner", contactId: "ct", conversationId: "conv",
    message, ad, isFirstInboundMessage: false,
  });
}

const last = () => h.sent.at(-1)!;
const lead = () => h.tables.lead_profiles?.[0] ?? {};

async function upToDni() {
  await say("hola");
  await say("Me llamo Ana Quispe");
  await tap("Casa");
  await tap("Agendar visita");
  await tap("Sí, acepto");
}

beforeEach(() => {
  process.env.ENCRYPTION_KEY = "ab".repeat(32);
  reset();
});

describe("the Alonzo template", () => {
  it("passes the activation checks", () => {
    expect(validateFlowForActivation(FLOW, TEMPLATE.nodes as never)).toEqual([]);
  });

  it("asks for consent with the exact approved text and buttons", () => {
    const node = TEMPLATE.nodes.find((n) => n.node_key === "ask_consent")!;
    expect((node.config as { text: string }).text).toBe(
      "Para agendar tu visita necesito tu DNI. También lo usaremos para revisar tu historial crediticio en una central de riesgo. ¿Estás de acuerdo?",
    );
    const titles = (node.config as { buttons: { title: string }[] }).buttons.map((b) => b.title);
    expect(titles).toEqual(["Sí, acepto", "Hablar con un asesor"]);
  });

  it("refuses to activate a DNI question without a tapped consent", () => {
    const without = TEMPLATE.nodes.filter((n) => n.node_key !== "save_consent");
    const messages = validateFlowForActivation(FLOW, without as never).map((i) => i.message);
    expect(messages).toContain("The ID number can only be asked for after recording the consent.");
    const bypass = TEMPLATE.nodes.map((n) =>
      n.node_key === "greet_back" ? { ...n, config: { ...n.config, next_node_key: "save_consent" } } : n,
    );
    expect(validateFlowForActivation(FLOW, bypass as never).map((i) => i.message)).toContain(
      "The consent can only come from a button the client taps.",
    );
  });
});

describe("requesting a visit", () => {
  it("walks the whole conversation and records it", async () => {
    await say("hola");
    expect(last().text).toContain("asistente virtual");
    await say("Me llamo Ana Quispe");
    expect(last().options?.map((o) => o.title)).toEqual(["Casa", "Departamento", "Busco otra cosa"]);
    await tap("Casa");
    expect(h.sent.slice(-3).map((m) => m.kind)).toEqual(["image", "document", "buttons"]);
    await tap("Agendar visita");
    expect(last().text).toBe(CONSENT_TEXT);
    expect(lead()).toMatchObject({ interest: "interested" });
    expect(lead().consent_at).toBeUndefined();
    await tap("Sí, acepto");
    expect(lead()).toMatchObject({ consent_text: CONSENT_TEXT });
    expect(Date.parse(lead().consent_at as string)).not.toBeNaN();
    await say(FAKE_DNI);
    await say("sábado a las 10");
    expect(last().text).toContain("••••2010");
    expect(last().text).toContain("sábado a las 10");
    await tap("Sí, enviar");

    expect(last().text).toContain("Un asesor revisará");
    expect(last().text).not.toMatch(/visita (está |ha sido )?confirmada/i);
    expect(h.tables.visits).toEqual([
      expect.objectContaining({ contact_id: "ct", property_id: "p-house", requested_text: "sábado a las 10" }),
    ]);
    expect(lead()).toMatchObject({ full_name: "Ana Quispe", interest: "priority", dni_last4: "2010", property_id: "p-house" });
    expect(h.tables.notifications.map((n) => [n.user_id, n.type])).toEqual([
      ["owner", "visit_requested"],
      ["advisor", "visit_requested"],
    ]);
    expect(h.tables.flow_runs[0].status).toBe("completed");
  });

  it("keeps the full DNI only in encrypted form", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    await upToDni();
    await say(`mi dni es ${FAKE_DNI}`);
    expect(decrypt(h.tables.contact_dni[0].dni_encrypted as string)).toBe(FAKE_DNI);
    expect(JSON.stringify(h.tables)).not.toContain(FAKE_DNI);
    expect(JSON.stringify(h.sent)).not.toContain(FAKE_DNI);
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain(FAKE_DNI);
  });

  it.each(["1234567", "123456789", "no tengo"])("asks again with an example for %s", async (bad) => {
    await upToDni();
    await say(bad);
    expect(last().text).toContain("Por ejemplo: 12345678");
    expect(h.tables.contact_dni ?? []).toEqual([]);
    expect(JSON.stringify(h.tables.flow_runs)).not.toContain(bad);
  });

  it("hands over to a person after three invalid tries", async () => {
    await upToDni();
    for (let i = 0; i < 3; i += 1) await say("123");
    expect(h.tables.flow_runs[0].status).toBe("handed_off");
    expect(h.tables.conversations[0].ai_autoreply_disabled).toBe(true);
    expect(h.tables.notifications[0].type).toBe("human_requested");
    expect(last().text).toContain("asesor");
  });

  it("does not ask for the DNI when the client prefers an advisor", async () => {
    await say("hola");
    await say("Ana");
    await tap("Departamento");
    await tap("Agendar visita");
    await tap("Hablar con un asesor");
    expect(lead().consent_at).toBeUndefined();
    expect(h.tables.visits ?? []).toEqual([]);
    expect(h.tables.notifications[0].type).toBe("human_requested");
  });

  it("lets the client change the time before sending", async () => {
    await upToDni();
    await say(FAKE_DNI);
    await say("no sé");
    expect(last().text).toContain("día y la hora");
    await say("domingo 3 pm");
    await tap("Cambiar horario");
    await say("lunes 11 am");
    await tap("Sí, enviar");
    expect(h.tables.visits).toHaveLength(1);
    expect(h.tables.visits[0].requested_text).toBe("lunes 11 am");
  });
});

describe("other paths", () => {
  it("saves what the client wants when nothing fits", async () => {
    await say("hola");
    await say("Ana");
    await tap("Casa");
    await tap("Busco otra cosa");
    await say("terreno para construir");
    await say("Zona inventada");
    await say("lo conversamos");
    expect(lead()).toMatchObject({
      looking_for: "terreno para construir", zone: "Zona inventada", budget: "lo conversamos",
    });
    expect(h.tables.flow_runs[0].status).toBe("completed");
  });

  it("shows the advertised listing without asking which one", async () => {
    await say("hola", { headline: "Departamento de estreno" });
    await say("Ana");
    expect(h.sent.at(-3)).toMatchObject({ kind: "image", link: "/p-flat.jpg" });
  });

  it("never offers an incomplete listing", async () => {
    h.tables.properties = [{ ...listing("p-house", "house", "Casa"), price: null }];
    await say("hola");
    await say("Ana");
    expect(h.sent.some((m) => m.kind === "image")).toBe(false);
    expect(last().text).toContain("¿qué estás buscando?");
  });

  it("hands over when a file cannot be sent", async () => {
    await say("hola");
    await say("Ana");
    h.mediaFails = true;
    await tap("Casa");
    expect(h.tables.flow_runs[0].status).toBe("failed");
    expect(h.tables.notifications[0].type).toBe("human_requested");
  });

  it("answers a request for a person at any step", async () => {
    await say("hola");
    await say("quiero hablar con un asesor");
    expect(h.tables.flow_runs[0].status).toBe("handed_off");
  });

  it("greets a returning client by name, but not right after finishing", async () => {
    await say("hola");
    await say("Ana");
    await tap("Busco otra cosa");
    await say("casa");
    await say("centro");
    await say("poco");
    const before = h.sent.length;
    expect((await say("gracias")).consumed).toBe(false);
    expect(h.sent).toHaveLength(before);
    h.tables.flow_runs[0].ended_at = new Date(Date.now() - 25 * 3600_000).toISOString();
    await say("buenas");
    expect(h.sent[before].text).toContain("¡Hola de nuevo, Ana!");
  });

  it("stays quiet while an advisor has the chat", async () => {
    h.tables.conversations[0].ai_autoreply_disabled = true;
    expect((await say("hola")).consumed).toBe(false);
    h.tables.conversations[0].ai_autoreply_disabled = false;
    h.tables.conversations[0].assigned_agent_id = "advisor";
    expect((await say("hola")).consumed).toBe(false);
    expect(h.sent).toEqual([]);
  });

  it("answers a question mid-flow, repeats the step and carries on", async () => {
    h.answer = { kind: "answer", text: "Sí, tiene cochera." };
    await say("hola");
    await say("Ana");
    await tap("Casa");
    await say("¿tiene cochera?");
    expect(h.sent.slice(-2).map((m) => m.text)).toEqual(["Sí, tiene cochera.", "¿Encaja con lo que buscas?"]);
    await tap("Agendar visita");
    expect(last().text).toBe(CONSENT_TEXT);
    expect(h.asked).toBe(1);
  });

  it("gives the client to an advisor when the AI can't answer", async () => {
    h.answer = { kind: "handoff" };
    await say("hola");
    await say("¿aceptan mascotas?");
    expect(h.tables.flow_runs[0].status).toBe("handed_off");
    expect(h.tables.conversations[0].ai_autoreply_disabled).toBe(true);
    expect(h.tables.notifications.length).toBeGreaterThan(0);
  });

  it("keeps going without the AI", async () => {
    await say("hola");
    await say("Ana");
    await tap("Busco otra cosa");
    await say("casa");
    await say("¿Cayma?");
    expect(lead().zone).toBe("¿Cayma?");
  });

  it("stops mid-conversation when an advisor takes the chat", async () => {
    await say("hola");
    h.tables.conversations[0].assigned_agent_id = "advisor";
    const count = h.sent.length;
    expect((await say("Ana")).consumed).toBe(false);
    expect(h.sent).toHaveLength(count);
    expect(h.tables.flow_runs[0].status).toBe("paused_by_agent");
  });

  it("handles a repeated delivery once", async () => {
    await say("hola");
    const message = { kind: "text" as const, text: "Ana", meta_message_id: "same" };
    await dispatch(message);
    const count = h.sent.length;
    expect((await dispatch(message)).outcome).toBe("duplicate_inbound_ignored");
    expect(h.sent).toHaveLength(count);
  });
});

describe("photos while the DNI is asked for", () => {
  it("drops the attachment and masks its caption and file name", async () => {
    await upToDni();
    const message = { type: "document", document: { caption: `DNI ${FAKE_DNI}`, filename: `${FAKE_DNI}.pdf` } };
    const result = await redactInbound(message, () => isAwaitingDni("acct", "ct"));
    expect(result).toEqual({ dni: FAKE_DNI, dropMedia: true });
    expect(JSON.stringify(message)).not.toContain(FAKE_DNI);
  });

  it("assumes the worst when it cannot check", async () => {
    h.failing.add("flow_runs");
    expect(await isAwaitingDni("acct", "ct")).toBe(true);
  });
});
