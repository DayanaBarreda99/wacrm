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
      "Para agendar tu visita necesitamos tu DNI.",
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
    expect(last().text).toBe("Hola, mi nombre es Alonzo, ¿cuál es tu nombre?");
    await say("Me llamo Ana Quispe");
    expect(last().options?.map((o) => o.title)).toEqual(["Casa", "Departamento", "Busco otra cosa"]);
    await tap("Casa");
    expect(h.sent.slice(-4).map((m) => m.kind)).toEqual(["text", "image", "document", "buttons"]);
    expect(h.sent.at(-4)!.text).toBe("¡Un gusto, Ana Quispe! Te dejo la información y fotos de la propiedad");
    await tap("Agendar visita");
    expect(last().text).toBe(CONSENT_TEXT);
    expect(lead()).toMatchObject({ interest: "interested", status: "interested" });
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
    expect(lead()).toMatchObject({ full_name: "Ana Quispe", interest: "priority", status: "visit_scheduled", dni_last4: "2010", property_id: "p-house" });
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

  it("says goodbye when the client is no longer interested", async () => {
    await say("hola");
    await say("Ana");
    await tap("Casa");
    await tap("Agendar visita");
    await say("ya no me interesa, está muy caro");
    expect(last().text).toContain("¡Gracias por escribirnos, Ana!");
    expect(h.tables.visits ?? []).toEqual([]);
    expect(h.tables.notifications ?? []).toEqual([]);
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

  it("sends the video between the photo and the PDF, only when there is one", async () => {
    h.tables.properties[0].video_url = "/p-house.mp4";
    await say("hola");
    await say("Ana");
    await tap("Casa");
    expect(h.sent.slice(-4).map((m) => m.kind)).toEqual(["image", "video", "document", "buttons"]);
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
    expect((await say("ajá")).consumed).toBe(false);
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
    expect(h.sent.slice(-2).map((m) => m.text)).toEqual(["¿Encaja con lo que buscas?", "Sí, tiene cochera."]);
    expect(last().options?.map((o) => o.title)).toEqual(["Agendar visita", "Busco otra cosa"]);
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

describe("what the client writes instead of tapping", () => {
  const upToFit = async () => {
    await say("hola");
    await say("Ana");
    await tap("Casa");
  };
  const texts = () => h.sent.map((m) => m.text);

  it.each(["quiero una cita", "quiero verla", "¿cuándo puedo ir?", "kiero ajendar", "separar una hora", "sí, me gusta"])(
    "books with «%s»",
    async (text) => {
      await upToFit();
      await say(text);
      expect(last().text).toBe(CONSENT_TEXT);
    },
  );

  it("never says the same thing twice when it doesn't understand", async () => {
    await upToFit();
    await say("mmm");
    await say("ehh");
    expect(texts().filter((t) => t === "¿Encaja con lo que buscas?")).toHaveLength(1);
    expect(new Set(texts()).size).toBe(texts().length);
    expect(last().options).toHaveLength(2);
    await say("mmm");
    expect(h.tables.flow_runs[0].status).toBe("handed_off");
  });

  it("tells the price only when asked, without the AI", async () => {
    await upToFit();
    expect(texts().join()).not.toMatch(/precio|S\/|1,000/i);
    await say("¿cuánto cuesta?");
    expect(last()).toMatchObject({ kind: "buttons", text: "El precio de Casa de prueba es S/ 1,000." });
    expect(h.asked).toBe(0);
    await tap("Agendar visita");
    expect(last().text).toBe(CONSENT_TEXT);
  });

  it("keeps the exact consent question above its button", async () => {
    await upToFit();
    await tap("Agendar visita");
    await say("¿cuánto cuesta?");
    expect(h.sent.at(-2)!.text).toContain("El precio de");
    expect(last().text).toBe(CONSENT_TEXT);
  });

  it("gives the right price at the menu, then shows it", async () => {
    await say("hola");
    await say("Ana");
    await say("¿cuánto cuesta el departamento?");
    expect(texts()).toContain("El precio de Depa de prueba es S/ 1,000.");
    expect(h.sent.some((m) => m.link === "/p-flat.jpg")).toBe(true);
  });

  it("does not give the price of another listing", async () => {
    h.tables.properties[1].pdf_url = null;
    await say("hola");
    await say("Ana");
    await say("¿cuánto cuesta el departamento?");
    expect(texts().join()).not.toContain("El precio de");
  });

  it.each(["¿eres un bot?", "¿eres una persona?"])("tells the truth at every step: %s", async (question) => {
    await say("hola");
    await say(question);
    expect(h.sent.at(-2)!.text).toContain("asistente virtual de la inmobiliaria, no una persona");
    await say("Ana");
    await tap("Busco otra cosa");
    await say(question);
    expect(h.sent.at(-2)!.text).toContain("no una persona");
    expect(lead().looking_for).toBeUndefined();
    expect(lead().full_name).toBe("Ana");
  });

  it("goes straight to booking for someone who arrived wanting a visit", async () => {
    await say("hola, quiero agendar una visita");
    await say("Ana");
    await tap("Casa");
    expect(texts()).not.toContain("¿Encaja con lo que buscas?");
    expect(last().text).toBe(CONSENT_TEXT);
    expect(lead().interest).toBe("interested");
  });

  it("doesn't take a wish to visit for a name or a search", async () => {
    await say("hola");
    await say("me gustaría conocerla");
    expect(last().text).toContain("tu nombre");
    await say("Ana");
    await tap("Busco otra cosa");
    await say("mejor quiero una cita");
    expect(lead().looking_for).toBeUndefined();
    expect(last().options?.map((o) => o.title)).toContain("Casa");
    await tap("Casa");
    expect(last().text).toBe(CONSENT_TEXT);
  });

  it("skips the menu when there is a single listing", async () => {
    h.tables.properties.pop();
    await say("hola");
    await say("Ana");
    expect(h.sent.slice(-4).map((m) => m.kind)).toEqual(["text", "image", "document", "buttons"]);
  });

  it("after finishing, still answers the price and books, once per message", async () => {
    await upToFit();
    await tap("Busco otra cosa");
    for (const answer of ["casa", "centro", "poco"]) await say(answer);
    expect(h.tables.flow_runs[0].status).toBe("completed");
    const price = { kind: "text" as const, text: "¿cuánto cuesta la casa?", meta_message_id: "late" };
    expect((await dispatch(price)).consumed).toBe(true);
    expect(last().text).toBe("El precio de Casa de prueba es S/ 1,000.");
    const count = h.sent.length;
    await dispatch(price);
    expect(h.sent).toHaveLength(count);
    await say("quiero agendar una visita");
    expect(h.tables.flow_runs).toHaveLength(2);
  });

  it("does not start over when a visit is already requested", async () => {
    await upToDni();
    await say(FAKE_DNI);
    await say("sábado a las 10");
    await tap("Sí, enviar");
    h.tables.visits[0].status = "pending"; // the column's default
    expect((await say("¿cuándo puedo ir?")).consumed).toBe(false);
    expect(h.tables.flow_runs).toHaveLength(1);
  });
});

describe("ID number and visit time in one message", () => {
  it("asks for both and accepts both", async () => {
    await upToDni();
    expect(last().text).toBe(
      "Para agendar una visita, por favor déjame tu número de DNI y la fecha y hora que te conviene.",
    );
    await say(`${FAKE_DNI}, sábado a las 10 am`);
    expect(last().text).toContain("• DNI: ••••2010\n• Día y hora: sábado a las 10 am");
    await tap("Sí, enviar");
    expect(h.tables.visits[0].requested_text).toBe("sábado a las 10 am");
    expect(JSON.stringify([h.tables, h.sent])).not.toContain(FAKE_DNI);
  });

  it.each([
    [`Mi DNI es ${FAKE_DNI} y el 10 de enero a las 3 pm`, "10 de enero a las 3 pm"],
    [`${FAKE_DNI} 15 de enero 4pm`, "15 de enero 4pm"],
    [`${FAKE_DNI}\n15/01/2027 10:00`, "15/01/2027 10:00"],
    [`${FAKE_DNI} 15-01-2027 10:00`, "15-01-2027 10:00"],
    [`mañana 5pm, dni ${FAKE_DNI}`, "mañana 5pm"],
  ])("reads %s", async (text, time) => {
    await upToDni();
    await say(text);
    expect(last().text).toContain("••••2010");
    expect(last().text).toContain(`Día y hora: ${time}\n`);
  });

  it("keeps the time when the number comes later or is mistyped", async () => {
    await upToDni();
    await say("¿puede ser el sábado a las 10?");
    expect(last().text).toBe("Anoté: sábado a las 10. Solo me falta tu número de DNI (8 dígitos).");
    await say("4030201");
    expect(last().text).toContain("exactamente 8 dígitos");
    await say(FAKE_DNI);
    expect(last().text).toContain("sábado a las 10");
    expect(last().options?.map((o) => o.title)).toContain("Sí, enviar");
  });

  it("asks when, if only the number came", async () => {
    await upToDni();
    await say(FAKE_DNI);
    expect(last().text).toContain("¿Qué día y a qué hora");
  });
});

describe("the ID number, written at once", () => {
  const upToConsent = async () => {
    await say("hola");
    await say("Ana");
    await tap("Casa");
    await tap("Agendar visita");
    expect(last().text).toBe(CONSENT_TEXT);
  };
  const storedDni = () => decrypt(h.tables.contact_dni[0].dni_encrypted as string);
  const timesAsked = () => h.sent.filter((m) => /necesitamos tu DNI|déjame tu número de DNI/.test(m.text)).length;

  it.each([`es ${FAKE_DNI}`, `mi dni es ${FAKE_DNI}`, FAKE_DNI, `sí, ${FAKE_DNI}`, `claro, mi DNI es: ${FAKE_DNI}, gracias`])(
    "takes «%s» at the consent question and asks only when",
    async (text) => {
      await upToConsent();
      await say(text);
      expect(storedDni()).toBe(FAKE_DNI);
      expect(lead()).toMatchObject({ consent_text: CONSENT_TEXT, dni_last4: "2010" });
      expect(last().text).toContain("¿Qué día y a qué hora");
      expect(timesAsked()).toBe(1);
      await say("sábado a las 10");
      expect(last().text).toContain("• DNI: ••••2010\n• Día y hora: sábado a las 10");
      await say("ya");
      expect(h.tables.visits).toHaveLength(1);
      expect(JSON.stringify([h.tables, h.sent])).not.toContain(FAKE_DNI);
    },
  );

  it("takes the time too when it comes along", async () => {
    await upToConsent();
    await say(`mi dni es ${FAKE_DNI}, el sábado a las 10 am`);
    expect(last().text).toContain("Día y hora: sábado a las 10 am\n");
  });

  it("keeps the number given before it was asked for, and never asks again", async () => {
    await say(`hola, quiero agendar una visita, mi dni es ${FAKE_DNI}`);
    expect(storedDni()).toBe(FAKE_DNI);
    expect(lead().consent_text).toContain("por iniciativa propia");
    await say("Ana");
    await tap("Casa");
    expect(last().text).toContain("¿Qué día y a qué hora");
    expect(timesAsked()).toBe(0);
  });

  it("reads the rest of a message that also carries it", async () => {
    await say("hola");
    await say(`soy Ana Quispe, mi dni es ${FAKE_DNI}`);
    expect(lead()).toMatchObject({ full_name: "Ana Quispe", dni_last4: "2010" });
    await tap("Casa");
    await say("sí");
    expect(last().text).toContain("¿Qué día y a qué hora");
  });

  it("answers a question sent with it", async () => {
    await upToConsent();
    await say(`mi dni es ${FAKE_DNI}, ¿cuánto cuesta?`);
    expect(h.sent.at(-2)!.text).toContain("El precio de");
    expect(last().text).toContain("¿Qué día y a qué hora");
  });

  it("lets the client correct it at the end", async () => {
    await upToConsent();
    await say(FAKE_DNI);
    await say("sábado a las 10");
    await say("mi dni es 50607080");
    expect(storedDni()).toBe("50607080");
    expect(h.tables.visits ?? []).toEqual([]);
    await say("sí");
    expect(h.tables.visits).toHaveLength(1);
  });

  it("remembers it for a client who comes back", async () => {
    await upToConsent();
    await say(FAKE_DNI);
    await say("luego");
    await say("hola");
    await tap("Casa");
    await say("sí");
    expect(last().text).toContain("¿Qué día y a qué hora");
    expect(timesAsked()).toBe(1);
  });

  it("does not take another long number for it", async () => {
    await say("hola");
    await say("Ana");
    await tap("Busco otra cosa");
    await say("casa");
    await say("centro");
    await say("10.000.000");
    expect(h.tables.contact_dni ?? []).toEqual([]);
  });
});

describe("yes, no and goodbye in the client's words", () => {
  const upTo = async (step: string) => {
    await say("hola");
    await say("Ana");
    await tap("Casa");
    if (step === "fit") return;
    await tap("Agendar visita");
    if (step === "consent") return;
    await tap("Sí, acepto");
    if (step === "dni") return;
    await say(FAKE_DNI);
    if (step === "time") return;
    await say("sábado a las 10");
  };

  it.each(["sí", "ya", "claro", "ok", "dale", "está bien", "de acuerdo", "acepto", "👍", "ok, gracias"])("yes: %s", async (yes) => {
    await upTo("fit");
    await say(yes);
    expect(last().text).toBe(CONSENT_TEXT);
    await say(yes);
    expect(lead().consent_text).toBe(CONSENT_TEXT);
    expect(last().text).toContain("número de DNI");
    await say(yes);
    expect(last().text).toContain("Escríbeme tu número de DNI");
    await say(FAKE_DNI);
    await say("sábado a las 10");
    await say(yes);
    expect(h.tables.visits).toHaveLength(1);
  });

  const STEPS = ["fit", "consent", "dni", "time", "confirm"];
  const BYES = ["no, nos vemos", "gracias", "luego", "no gracias", "chau", "ya no, gracias", "ok, luego te aviso", "ahora no"];
  it.each(STEPS.flatMap((step) => BYES.map((bye) => [step, bye])))("at %s, «%s» ends kindly", async (step, bye) => {
    await upTo(step);
    await say(bye);
    expect(last()).toMatchObject({ kind: "text" });
    expect(last().text).toMatch(/^¡Gracias por escribirnos, Ana!/);
    expect(last().text.includes("No envié la solicitud")).toBe(step === "confirm");
    expect(h.tables.flow_runs[0]).toMatchObject({ status: "completed", end_reason: "client_goodbye" });
    expect(h.tables.visits ?? []).toEqual([]);
    expect(h.tables.notifications ?? []).toEqual([]);
    expect(h.tables.conversations[0].ai_autoreply_disabled).toBe(false);
    await say("hola");
    expect(h.sent.at(-2)!.text).toBe("¡Hola de nuevo, Ana!");
  });

  it.each(["consent", "dni", "time", "confirm"])("a plain «no» at %s sends nothing", async (step) => {
    await upTo(step);
    await say("no");
    expect(last().text).toContain("Gracias por escribirnos");
    expect(h.tables.visits ?? []).toEqual([]);
    expect(h.tables.notifications ?? []).toEqual([]);
  });

  it("a plain «no» to whether it fits looks for something else", async () => {
    await upTo("fit");
    await say("no");
    expect(last().text).toContain("¿qué estás buscando?");
  });

  it("still gives a person to whoever asks for one", async () => {
    await upTo("confirm");
    await say("no, quiero hablar con un asesor");
    expect(h.tables.flow_runs[0].status).toBe("handed_off");
  });

  it("answers a thank-you once the visit is requested, without starting over", async () => {
    await upTo("confirm");
    await say("ok");
    await say("gracias");
    expect(last().text).toBe("¡Gracias a ti, Ana! Que tengas un buen día.");
    expect(h.tables.flow_runs).toHaveLength(1);
  });
});

describe("questions", () => {
  const upToFit = async () => {
    h.tables.assistant_settings = [
      { account_id: "acct", assistant_name: "Alonzo", faqs: [{ question: "¿Se paga alcabala?", answer: "Sí, se paga alcabala." }] },
    ];
    h.tables.properties[0].features = "Conexión para terma y tanque de agua\nResidencial privada";
    await say("hola");
    await say("Ana");
    await tap("Casa");
  };

  it("answers with what the team wrote, without the AI", async () => {
    await upToFit();
    await say("hay que pagar alcabala?");
    expect(last()).toMatchObject({ kind: "buttons", text: "Sí, se paga alcabala." });
    await say("¿tiene terma?");
    expect(last().text).toBe("En la información de Casa de prueba figura: conexión para terma y tanque de agua.");
    expect(h.asked).toBe(0);
  });

  it("admits what it doesn't know, never inventing, and then hands over", async () => {
    await upToFit();
    await say("¿aceptan mascotas?");
    expect(last().text).toContain("prefiero no inventarlo");
    expect(last().options).toHaveLength(2);
    await say("¿cuánto es la alcabala?");
    expect(last().text).toContain("Tampoco tengo confirmado");
    await say("¿tiene cochera?");
    expect(h.tables.flow_runs[0].status).toBe("handed_off");
  });
});
